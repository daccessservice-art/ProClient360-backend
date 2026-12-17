// ✅ NEW — Employee Skill Matcher
// Ranks employees by their HR-rated skills (1–10).
// Used today by:  POST /api/employee/skills/match
// Use it later from Ticket / Service / Task / AI code, e.g.:
//
//   const { findBestEmployeesForSkills, suggestEmployeesForText } = require('../services/skillMatcher');
//   const best = await findBestEmployeesForSkills(companyId, ['CCTV', 'Networking'], { limit: 3 });
//   const fromTicket = await suggestEmployeesForText(companyId, ticket.description);
//
// When you add an LLM later, let it pick the skill names from the ticket text,
// then pass them to findBestEmployeesForSkills(). The ranking stays here, so it
// is explainable (every result carries a plain "reason").

const mongoose = require('mongoose');
const Employee = require('../models/employeeModel');

const MAX_SKILLS = 30;
const MAX_NAME_LENGTH = 60;
const MAX_NOTES_LENGTH = 200;

// "Node.JS  " -> "node.js", "C++" -> "c++", "CCTV / Biometric" -> "cctv biometric"
const toSkillKey = (name) =>
  String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9+#.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const ratingLevel = (rating) => {
  if (rating >= 9) return 'Expert';
  if (rating >= 7) return 'Advanced';
  if (rating >= 4) return 'Intermediate';
  return 'Beginner';
};

// Validate + clean what the HR popup sends. Returns { skills } or { error }.
const normalizeSkills = (input) => {
  if (!Array.isArray(input)) return { error: 'Skills must be a list' };
  if (input.length > MAX_SKILLS) return { error: `Maximum ${MAX_SKILLS} skills allowed per employee` };

  const byKey = new Map();
  for (const raw of input) {
    const name = String(raw?.name || '').replace(/\s+/g, ' ').trim();
    if (!name) continue; // ignore empty rows
    if (name.length > MAX_NAME_LENGTH) {
      return { error: `Skill name "${name.slice(0, 20)}..." is too long (max ${MAX_NAME_LENGTH} characters)` };
    }
    const key = toSkillKey(name);
    if (!key) return { error: `Skill name "${name}" is not valid` };

    const rating = Number(raw?.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 10) {
      return { error: `Rating for "${name}" must be a whole number from 1 to 10` };
    }
    const notes = String(raw?.notes || '').trim().slice(0, MAX_NOTES_LENGTH);

    if (byKey.has(key)) return { error: `Skill "${name}" is added twice` };
    byKey.set(key, { name, key, rating, notes });
  }
  return { skills: [...byKey.values()] };
};

// Readable text for Employee History: "CCTV (9/10), Networking (6/10)"
const skillsToText = (skills = []) =>
  [...skills]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((s) => `${s.name} (${s.rating}/10)`)
    .join(', ');

// Does employee skill key match the required key?
// exact = full credit, whole-word contains ("cctv" vs "cctv installation") = 80%
const matchStrength = (empKey, reqKey) => {
  if (empKey === reqKey) return 1;
  const e = ` ${empKey} `;
  const r = ` ${reqKey} `;
  if (e.includes(r) || r.includes(e)) return 0.8;
  return 0;
};

/**
 * Rank employees of a company for a set of required skills.
 * @param {ObjectId|string} companyId
 * @param {Array<string|{name:string, weight?:number}>} requiredSkills
 * @param {{limit?:number, minRating?:number, departmentId?:string, excludeIds?:string[]}} options
 */
const findBestEmployeesForSkills = async (companyId, requiredSkills = [], options = {}) => {
  const limit = Math.min(Math.max(parseInt(options.limit, 10) || 5, 1), 50);
  const minRating = Math.min(Math.max(parseInt(options.minRating, 10) || 1, 1), 10);
  const excludeIds = new Set((options.excludeIds || []).map(String));

  // clean + dedupe required skills
  const required = [];
  const seen = new Set();
  for (const item of requiredSkills) {
    const name = typeof item === 'string' ? item : item?.name;
    const key = toSkillKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const weight = Number(typeof item === 'object' && item?.weight) || 1;
    required.push({ name: String(name).trim(), key, weight: Math.min(Math.max(weight, 0.1), 10) });
  }
  if (required.length === 0) return [];

  const filter = { company: companyId, 'skills.0': { $exists: true } };
  if (options.departmentId) filter.department = options.departmentId;

  const employees = await Employee.find(filter)
    .select('name email mobileNo department designation skills')
    .populate('department', 'name')
    .populate('designation', 'name')
    .lean();

  const totalWeight = required.reduce((sum, r) => sum + r.weight, 0);
  const results = [];

  for (const emp of employees) {
    if (excludeIds.has(String(emp._id))) continue;

    let weighted = 0;
    const matchedSkills = [];
    const missingSkills = [];

    for (const req of required) {
      let best = null;
      for (const s of emp.skills || []) {
        const strength = matchStrength(s.key || toSkillKey(s.name), req.key);
        if (strength === 0 || s.rating < minRating) continue;
        const effective = s.rating * strength;
        if (!best || effective > best.effective) best = { skill: s, strength, effective };
      }
      if (best) {
        weighted += req.weight * best.effective;
        matchedSkills.push({
          required: req.name,
          name: best.skill.name,
          rating: best.skill.rating,
          level: ratingLevel(best.skill.rating),
          exactMatch: best.strength === 1,
        });
      } else {
        missingSkills.push(req.name);
      }
    }

    if (matchedSkills.length === 0) continue;

    const score = Math.round((weighted / (totalWeight * 10)) * 100); // 0–100
    const coverage = Math.round((matchedSkills.length / required.length) * 100); // % of skills they have

    const hasText = matchedSkills
      .map((m) => `${m.name} ${m.rating}/10 (${m.level})`)
      .join(', ');
    const reason = `Has ${hasText}.` + (missingSkills.length ? ` Missing: ${missingSkills.join(', ')}.` : '');

    results.push({
      employeeId: emp._id,
      name: emp.name,
      email: emp.email,
      mobileNo: emp.mobileNo,
      department: emp.department?.name || '',
      designation: emp.designation?.name || '',
      score,
      coverage,
      matchedSkills,
      missingSkills,
      reason,
    });
  }

  results.sort((a, b) => b.score - a.score || b.coverage - a.coverage || a.name.localeCompare(b.name));
  return results.slice(0, limit);
};

// All distinct skills used in a company (for autocomplete + text detection)
const getCompanySkills = async (companyId) => {
  const rows = await Employee.aggregate([
    { $match: { company: new mongoose.Types.ObjectId(String(companyId)) } },
    { $unwind: '$skills' },
    {
      $group: {
        _id: '$skills.key',
        name: { $first: '$skills.name' },
        employees: { $sum: 1 },
        avgRating: { $avg: '$skills.rating' },
        maxRating: { $max: '$skills.rating' },
      },
    },
    { $sort: { employees: -1, name: 1 } },
  ]);
  return rows.map((r) => ({
    key: r._id,
    name: r.name,
    employees: r.employees,
    avgRating: Math.round(r.avgRating * 10) / 10,
    maxRating: r.maxRating,
  }));
};

/**
 * Free text (ticket / service / task description) -> detected skills -> best employees.
 * Detection = known company skill names found in the text (no AI needed yet).
 */
const suggestEmployeesForText = async (companyId, text, options = {}) => {
  const textKey = ` ${toSkillKey(text)} `;
  if (!textKey.trim()) return { detectedSkills: [], suggestions: [] };

  const companySkills = await getCompanySkills(companyId);
  const detectedSkills = companySkills
    .filter((s) => s.key && textKey.includes(` ${s.key} `))
    .map((s) => s.name);

  if (detectedSkills.length === 0) return { detectedSkills: [], suggestions: [] };

  const suggestions = await findBestEmployeesForSkills(companyId, detectedSkills, options);
  return { detectedSkills, suggestions };
};

module.exports = {
  MAX_SKILLS,
  toSkillKey,
  ratingLevel,
  normalizeSkills,
  skillsToText,
  findBestEmployeesForSkills,
  getCompanySkills,
  suggestEmployeesForText,
};