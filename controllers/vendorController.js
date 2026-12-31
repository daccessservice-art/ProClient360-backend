const mongoose = require('mongoose');
const Vendor = require("../models/vendorModel");
const VendorHistory = require("../models/vendorHistoryModel");
const VendorLink = require("../models/vendorLinkModel");

// Vendor types shown as cards on the Vendor Master page (same list as vendorModel enum)
const VENDOR_TYPES = [
  "Import", "B2B Material", "Labour Contractor", "Turnkey Contractor",
  "Logistics", "Service", "Freelancer", "Other",
];

// Finds the matching card for a saved type. Ignores extra spaces / upper-lower case.
// Empty or unknown types go to "Other".
const toCardType = (value) => {
  const v = String(value || "").trim().toLowerCase();
  return VENDOR_TYPES.find((t) => t.toLowerCase() === v) || "Other";
};

// Mongo filter that returns exactly the vendors counted in a card
const buildTypeFilter = (type) => {
  const cardType = toCardType(type);
  if (cardType === "Other") {
    const named = VENDOR_TYPES.filter((t) => t !== "Other").join("|");
    return { $not: new RegExp(`^\\s*(${named})\\s*$`, "i") };
  }
  return new RegExp(`^\\s*${cardType}\\s*$`, "i");
};

exports.getVendor = async (req, res) => {
  try {
    const vendor = await Vendor.findById(req.params.id);
    if (!vendor) {
      return res.status(404).json({ success: false, error: "Vendor not found" });
    }
    res.status(200).json({ success: true, message: "Vendor fetched successfully", vendor });
  } catch (error) {
    res.status(500).json({ error: "Error in getting a vendor: " + error.message });
  }
};

exports.getVendorByName = async (req, res) => {
  try {
    const { name } = req.params;

    let query = {
      vendorName: { $regex: new RegExp(name, 'i') }
    };

    if (req.user) {
      query.company = req.user.company ? req.user.company : req.user._id;
    }

    const vendor = await Vendor.findOne(query);

    if (!vendor) {
      return res.status(404).json({ success: false, error: "Vendor not found" });
    }

    res.status(200).json({ success: true, vendor });
  } catch (error) {
    res.status(500).json({ success: false, error: "Error fetching vendor: " + error.message });
  }
};

exports.showAll = async (req, res) => {
  try {
    const user = req.user;

    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const limit = Math.max(parseInt(req.query.limit) || 10, 1);
    const skip = (page - 1) * limit;

    const { q, type, link } = req.query;

    const isValidParam = (v) =>
      v !== undefined &&
      v !== null &&
      String(v).trim() !== "" &&
      !["null", "undefined"].includes(String(v).trim().toLowerCase());

    const query = {
      company: user.company ? user.company : user._id,
    };

    // ✅ NEW: filter by vendor type (card click)
    if (isValidParam(type)) {
      query.typeOfVendor = buildTypeFilter(type);
    }

    // ✅ NEW: link-registered filter done on server (pagination stays correct)
    if (link === "true") {
      query.registeredFromLink = true;
    }

    // ✅ FIXED: search (incl. Vendor Products / Services), regex-safe
    if (isValidParam(q)) {
      const escaped = String(q).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const searchRegex = new RegExp(escaped, "i");
      query.$or = [
        { vendorName: { $regex: searchRegex } },
        { email: { $regex: searchRegex } },
        { GSTNo: { $regex: searchRegex } },
        { phoneNumber1: { $regex: searchRegex } },
        { phoneNumber2: { $regex: searchRegex } },
        { typeOfVendor: { $regex: searchRegex } },
        { customVendorType: { $regex: searchRegex } },
        { materialCategory: { $regex: searchRegex } },
        { customMaterialCategory: { $regex: searchRegex } },
        { brandsWorkWith: { $regex: searchRegex } },
        { brandName: { $regex: searchRegex } },
        { vendorProducts: { $regex: searchRegex } },
      ];
    }

    const [vendors, totalVendors] = await Promise.all([
      Vendor.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate("createdBy", "name email")
        .populate("company", "name")
        .lean(),
      Vendor.countDocuments(query),
    ]);

    const totalPages = Math.ceil(totalVendors / limit);

    // ✅ FIXED: always 200 (empty list instead of 404) so the grid clears properly
    res.status(200).json({
      success: true,
      vendors,
      pagination: {
        currentPage: page,
        totalPages,
        totalVendors,
        limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: "Error while fetching vendors: " + error.message,
    });
  }
};

// ✅ NEW: Aggregate vendor counts by typeOfVendor across ALL vendors
// belonging to the company (not just the current paginated page).
// This powers the summary cards on the Vendor Master page.
exports.getVendorTypeCounts = async (req, res) => {
  try {
    const user = req.user;
    const companyId = user.company ? user.company : user._id;

    const counts = await Vendor.aggregate([
      { $match: { company: new mongoose.Types.ObjectId(companyId) } },
      { $group: { _id: "$typeOfVendor", count: { $sum: 1 } } }
    ]);

    // Every card starts at 0, and every vendor is counted in exactly one card,
    // so the cards always add up to the total
    const countByType = {};
    VENDOR_TYPES.forEach((t) => { countByType[t] = 0; });

    let totalVendors = 0;
    counts.forEach((c) => {
      countByType[toCardType(c._id)] += c.count;
      totalVendors += c.count;
    });

    res.status(200).json({
      success: true,
      countByType,
      totalVendors
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: "Error fetching vendor type counts: " + error.message
    });
  }
};

// helper: if email is "na" or has no "@", make it unique
const normalizeEmail = (email) => {
  const e = email.toLowerCase().trim();
  if (e === 'na' || !e.includes('@')) {
    return `na_${Date.now()}_${Math.random().toString(36).slice(2, 7)}@vendor.local`;
  }
  return e;
};

exports.createVendor = async (req, res) => {
  try {
    const user = req.user;
    const {
      vendorName,
      typeOfVendor,
      materialCategory,
      customMaterialCategory,
      vendorRating,
      brandsWorkWith,
      billingAddress,
      email,
      GSTNo,
      vendorContactPersonName1,
      phoneNumber1,
      vendorContactPersonName2,
      phoneNumber2,
      customVendorType,
      remarks,
      manualAddress,
      vendorProducts,
    } = req.body;

    let addressData = billingAddress;
    if (typeOfVendor === 'Import' || typeOfVendor === 'Other') {
      addressData = {
        add: "Not applicable for this vendor type",
        city: "N/A",
        state: "N/A",
        country: "N/A",
        pincode: 0
      };
    }

    const newVendor = Vendor({
      vendorName,
      typeOfVendor,
      materialCategory,
      customMaterialCategory: materialCategory === 'Other' ? customMaterialCategory : "",
      vendorRating,
      brandsWorkWith: typeOfVendor === 'B2B Material' ? brandsWorkWith : "",
      company: user.company ? user.company : user._id,
      email: normalizeEmail(email),
      createdBy: user._id,
      vendorContactPersonName1,
      phoneNumber1,
      vendorContactPersonName2,
      phoneNumber2,
      billingAddress: addressData,
      GSTNo,
      customVendorType: typeOfVendor === 'Other' ? customVendorType : "",
      remarks: remarks || "",
      manualAddress: typeOfVendor === 'Import' ? manualAddress : "",
      vendorProducts: vendorProducts || "",
    });

    if (newVendor) {
      await newVendor.save();
      res.status(201).json({ success: true, message: "Vendor created successfully" });
    } else {
      res.status(400).json({ success: false, error: "Invalid vendor data" });
    }
  } catch (error) {
    if (error.name === "ValidationError") {
      res.status(400).json({ success: false, error: error.message });
    } else {
      res.status(500).json({ error: "Error creating vendor: " + error.message });
    }
  }
};

exports.deleteVendor = async (req, res) => {
  try {
    const vendorId = req.params.id;

    const vendor = await Vendor.findById(vendorId);
    if (!vendor) {
      return res.status(404).json({ success: false, error: "Vendor Not Found!!" });
    }

    await Vendor.findByIdAndDelete(vendorId);

    res.status(200).json({ success: true, message: "Vendor deleted successfully" });
  } catch (error) {
    res.status(500).json({ success: false, error: "Error while deleting vendor: " + error.message });
  }
};

exports.updateVendor = async (req, res) => {
  try {
    const { id } = req.params;
    const updatedData = req.body;

    if (updatedData.email) {
      updatedData.email = normalizeEmail(updatedData.email);
    }

    if (updatedData.materialCategory && updatedData.materialCategory !== 'Other') {
      updatedData.customMaterialCategory = "";
    }

    const existingVendor = await Vendor.findById(id);

    if (!existingVendor) {
      return res.status(404).json({ success: false, error: "Vendor not found" });
    }

    let changes = [];

    const trackChanges = (fieldName, oldValue, newValue) => {
      if (oldValue !== newValue) {
        changes.push({
          vendorId: id,
          fieldName,
          oldValue,
          newValue,
          changeReason: req.body.changeReason || "Updated via vendor edit",
        });
      }
    };

    trackChanges("vendorName", existingVendor.vendorName, updatedData.vendorName);
    trackChanges("typeOfVendor", existingVendor.typeOfVendor, updatedData.typeOfVendor);
    trackChanges("materialCategory", existingVendor.materialCategory, updatedData.materialCategory);
    trackChanges("customMaterialCategory", existingVendor.customMaterialCategory, updatedData.customMaterialCategory);
    trackChanges("vendorRating", existingVendor.vendorRating, updatedData.vendorRating);
    trackChanges("brandsWorkWith", existingVendor.brandsWorkWith, updatedData.brandsWorkWith);
    trackChanges("email", existingVendor.email, updatedData.email);
    trackChanges("GSTNo", existingVendor.GSTNo, updatedData.GSTNo);
    trackChanges("vendorContactPersonName1", existingVendor.vendorContactPersonName1, updatedData.vendorContactPersonName1);
    trackChanges("phoneNumber1", existingVendor.phoneNumber1, updatedData.phoneNumber1);
    trackChanges("vendorContactPersonName2", existingVendor.vendorContactPersonName2, updatedData.vendorContactPersonName2);
    trackChanges("phoneNumber2", existingVendor.phoneNumber2, updatedData.phoneNumber2);
    trackChanges("customVendorType", existingVendor.customVendorType, updatedData.customVendorType);
    trackChanges("remarks", existingVendor.remarks, updatedData.remarks);
    trackChanges("manualAddress", existingVendor.manualAddress, updatedData.manualAddress);
    trackChanges("vendorProducts", existingVendor.vendorProducts, updatedData.vendorProducts);

    if (updatedData.typeOfVendor !== 'Import' && updatedData.typeOfVendor !== 'Other' && updatedData.billingAddress) {
      trackChanges("billingAddress.add", existingVendor.billingAddress?.add, updatedData.billingAddress.add);
      trackChanges("billingAddress.city", existingVendor.billingAddress?.city, updatedData.billingAddress.city);
      trackChanges("billingAddress.state", existingVendor.billingAddress?.state, updatedData.billingAddress.state);
      trackChanges("billingAddress.country", existingVendor.billingAddress?.country, updatedData.billingAddress.country);
      trackChanges("billingAddress.pincode", existingVendor.billingAddress?.pincode, updatedData.billingAddress.pincode);
    }

    if (updatedData.typeOfVendor === 'Import' || updatedData.typeOfVendor === 'Other') {
      updatedData.billingAddress = {
        add: "Not applicable for this vendor type",
        city: "N/A",
        state: "N/A",
        country: "N/A",
        pincode: 0
      };
    }

    const updatedVendor = await Vendor.findByIdAndUpdate(id, updatedData, {
      new: true,
      runValidators: true,
    });

    if (changes.length > 0) {
      await VendorHistory.insertMany(changes);
    }

    res.status(200).json({ success: true, message: "Vendor updated successfully", updatedVendor });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, error: "Error updating vendor: " + error.message });
  }
};

exports.generateVendorLink = async (req, res) => {
  try {
    const { linkId, linkUrl } = req.body;
    const user = req.user;

    const existingLink = await VendorLink.findOne({ linkId });
    if (existingLink) {
      return res.status(400).json({ success: false, error: "Link ID already exists" });
    }

    const newVendorLink = new VendorLink({
      linkId,
      linkUrl,
      company: user.company ? user.company : user._id,
      createdBy: user._id,
      isActive: true
    });

    await newVendorLink.save();

    res.status(201).json({ success: true, message: "Vendor link generated successfully", linkId });
  } catch (error) {
    res.status(500).json({ success: false, error: "Error generating vendor link: " + error.message });
  }
};

exports.getVendorLink = async (req, res) => {
  try {
    const { linkId } = req.params;

    // ✅ CHANGED: populate the company so we can send back its name/logo
    // for the public vendor registration page (company-wise logo fix)
    const vendorLink = await VendorLink.findOne({ linkId }).populate('company', 'name logo');

    if (!vendorLink) {
      return res.status(404).json({ success: false, error: "Invalid link ID" });
    }

    if (!vendorLink.isActive) {
      return res.status(404).json({ success: false, error: "Link has already been used" });
    }

    res.status(200).json({
      success: true,
      linkId,
      // ✅ NEW: company info so the frontend can show the correct logo per company
      company: {
        name: vendorLink.company?.name || '',
        logo: vendorLink.company?.logo || null
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: "Error fetching vendor link: " + error.message });
  }
};

exports.registerVendorFromLink = async (req, res) => {
  try {
    if (req.body instanceof Object && !(req.body instanceof Array)) {
      let linkId = null;
      let vendorId = null;

      if (req.body.linkId) linkId = req.body.linkId;
      if (req.body.vendorId) vendorId = req.body.vendorId;

      if (req.headers['content-type'] && req.headers['content-type'].includes('multipart/form-data')) {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
          const data = Buffer.concat(chunks).toString();
          const formData = {};
          data.split('\r\n').forEach(line => {
            if (line.includes('Content-Disposition') && line.includes('name=')) {
              const nameMatch = line.match(/name="([^"]+)"/);
              if (nameMatch) {
                const fieldName = nameMatch[1];
                const nextLineIndex = data.split('\r\n').indexOf(line) + 2;
                const value = data.split('\r\n')[nextLineIndex];
                formData[fieldName] = value;
              }
            }
          });
          linkId = formData.linkId;
          vendorId = formData.vendorId;
          processVendorRegistration(linkId, vendorId, formData, res);
        });
        return;
      }

      if (!linkId) {
        return res.status(400).json({ success: false, error: "No linkId provided" });
      }

      processVendorRegistration(linkId, vendorId, req.body, res);
    } else {
      return res.status(400).json({ success: false, error: "Invalid request format" });
    }
  } catch (error) {
    console.error("Error in registerVendorFromLink:", error);
    res.status(500).json({ success: false, error: "Error registering vendor: " + error.message });
  }
};

async function processVendorRegistration(linkId, vendorId, formData, res) {
  try {
    const vendorLink = await VendorLink.findOne({ linkId, isActive: true });

    if (!vendorLink) {
      return res.status(400).json({ success: false, error: "Invalid or expired link" });
    }

    const vendorData = {};

    const vendorFields = [
      'vendorName', 'email', 'typeOfVendor', 'GSTNo', 'brandName', 'modelName',
      'price', 'websiteURL', 'linkedinURL', 'twitterProfile', 'vendorContactPersonName1',
      'phoneNumber1', 'vendorContactPersonName2', 'phoneNumber2', 'materialCategory',
      'customMaterialCategory', 'vendorRating', 'brandsWorkWith', 'customVendorType',
      'remarks', 'manualAddress',
      'vendorProducts',
    ];

    vendorFields.forEach(field => {
      if (formData[field]) vendorData[field] = formData[field];
    });

    if (vendorData.email) {
      vendorData.email = normalizeEmail(vendorData.email);
    }

    if (vendorData.materialCategory && vendorData.materialCategory !== 'Other') {
      vendorData.customMaterialCategory = "";
    }

    if (formData['billingAddress.add'] || formData['billingAddress.city'] ||
      formData['billingAddress.state'] || formData['billingAddress.country'] ||
      formData['billingAddress.pincode']) {
      vendorData.billingAddress = {
        add: formData['billingAddress.add'] || "",
        city: formData['billingAddress.city'] || "",
        state: formData['billingAddress.state'] || "",
        country: formData['billingAddress.country'] || "",
        pincode: formData['billingAddress.pincode'] || 0
      };
    }

    if (vendorData.typeOfVendor === 'Import' || vendorData.typeOfVendor === 'Other') {
      vendorData.billingAddress = {
        add: "Not applicable for this vendor type",
        city: "N/A",
        state: "N/A",
        country: "N/A",
        pincode: 0
      };
    }

    vendorData.company = vendorLink.company;
    vendorData.registeredFromLink = true;
    vendorData.linkId = linkId;

    let vendor;

    if (vendorId) {
      vendor = await Vendor.findByIdAndUpdate(vendorId, vendorData, { new: true, runValidators: true });
      if (!vendor) {
        return res.status(404).json({ success: false, error: "Vendor not found for update" });
      }
    } else {
      const existingVendor = await Vendor.findOne({ email: vendorData.email, company: vendorData.company });

      if (existingVendor) {
        vendor = await Vendor.findByIdAndUpdate(existingVendor._id, vendorData, { new: true, runValidators: true });
      } else {
        vendor = new Vendor(vendorData);
        await vendor.save();
      }

      vendorLink.usedBy = vendor._id;
      vendorLink.usedAt = new Date();
      vendorLink.isActive = false;
      await vendorLink.save();
    }

    res.status(201).json({
      success: true,
      message: vendorId ? "Vendor updated successfully" : "Vendor registered successfully",
      vendor
    });
  } catch (error) {
    console.error("Error in processVendorRegistration:", error);
    res.status(500).json({ success: false, error: "Error registering vendor: " + error.message });
  }
}