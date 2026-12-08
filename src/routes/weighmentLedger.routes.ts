import { Router } from 'express';
import { PrismaClient } from '@prisma/client';

const router = Router();
const prisma = new PrismaClient();

/**
 * Ensures any unique PET Strap sizes/specifications present in weighment entries
 * exist in the Product Master (Product table). If not found, auto-creates them.
 */
async function ensurePetStrapProductsExist(entries: any[]): Promise<string[]> {
  const createdSkus: string[] = [];
  try {
    // 1. Collect unique size specifications
    const uniqueSpecs = new Map<string, {
      width: number;
      thickness: number;
      surface: 'Plain' | 'Embossed';
      billedWeight: number;
      color: string;
      productName: string;
      sizeDimensions: string;
    }>();

    for (const item of entries) {
      const rawDim = String(item.sizeDimensions || '').trim();
      const rawName = String(item.productName || '').trim();
      
      const match = rawDim.match(/(\d+(?:\.\d+)?)\s*[xX]\s*(\d+(?:\.\d+)?)/) ||
                    rawName.match(/(\d+(?:\.\d+)?)\s*[xX]\s*(\d+(?:\.\d+)?)/);
      
      if (!match) continue;

      const width = parseFloat(match[1]);
      const thickness = parseFloat(match[2]);
      if (isNaN(width) || isNaN(thickness) || width <= 0 || thickness <= 0) continue;

      const isEmbossed = /emboss/i.test(rawName) || /emboss/i.test(rawDim);
      const surface: 'Plain' | 'Embossed' = isEmbossed ? 'Embossed' : 'Plain';
      const billedWeight = Number(item.billedWeightKg) || (width >= 19 ? 25 : 20);
      const color = String(item.color || 'Green').trim();

      const specKey = `${width.toFixed(2)}_${thickness.toFixed(2)}_${surface.toLowerCase()}`;
      if (!uniqueSpecs.has(specKey)) {
        uniqueSpecs.set(specKey, {
          width,
          thickness,
          surface,
          billedWeight,
          color,
          productName: `${width.toFixed(2)} X ${thickness.toFixed(2)} PET Strap Roll (${surface})`,
          sizeDimensions: `${width.toFixed(2)} X ${thickness.toFixed(2)}`
        });
      }
    }

    if (uniqueSpecs.size === 0) return createdSkus;

    // 2. Ensure Category 'PET STRAP' exists
    let petCategory = await prisma.category.findFirst({
      where: { name: { equals: 'PET STRAP', mode: 'insensitive' } }
    });
    if (!petCategory) {
      petCategory = await prisma.category.create({
        data: { name: 'PET STRAP' }
      });
    }

    // 3. Ensure Unit 'Roll' or 'Kg' exists
    let rollUnit = await prisma.unit.findFirst({
      where: { name: { equals: 'Roll', mode: 'insensitive' } }
    });
    if (!rollUnit) {
      rollUnit = await prisma.unit.findFirst({
        where: { name: { equals: 'Kg', mode: 'insensitive' } }
      });
    }

    // 4. Query existing SKUs starting with 'PSR'
    const existingPsrProducts = await prisma.product.findMany({
      where: { sku: { startsWith: 'PSR' } },
      select: { sku: true }
    });

    let maxSeq = 0;
    existingPsrProducts.forEach(p => {
      const numPart = p.sku.replace(/\D/g, '');
      const num = parseInt(numPart, 10);
      if (!isNaN(num) && num > maxSeq) {
        maxSeq = num;
      }
    });

    // 5. Check and auto-create products for each unique spec
    for (const spec of uniqueSpecs.values()) {
      // Check if product already exists by width, thickness & surface, or by exact formatted name
      const existingProduct = await prisma.product.findFirst({
        where: {
          OR: [
            {
              AND: [
                { rollWidth: spec.width },
                { thickness: spec.thickness },
                { rollSurface: { equals: spec.surface, mode: 'insensitive' } }
              ]
            },
            {
              name: { equals: spec.productName, mode: 'insensitive' }
            },
            {
              name: { equals: `${spec.width} X ${spec.thickness} PET Strap Roll (${spec.surface})`, mode: 'insensitive' }
            }
          ]
        }
      });

      if (!existingProduct) {
        maxSeq++;
        let candidateSku = `PSR${String(maxSeq).padStart(maxSeq >= 1000 ? 4 : 3, '0')}`;
        while (await prisma.product.findUnique({ where: { sku: candidateSku } })) {
          maxSeq++;
          candidateSku = `PSR${String(maxSeq).padStart(maxSeq >= 1000 ? 4 : 3, '0')}`;
        }

        const newProd = await prisma.product.create({
          data: {
            sku: candidateSku,
            name: spec.productName,
            quantity: 0,
            cost_price: 120.00,
            selling_price: 150.00,
            min_stock: 50,
            location: 'D-31',
            status: 'Active',
            categoryId: petCategory.id,
            unitId: rollUnit?.id || null,
            company: 'PATEL STRAP PVT LTD',
            partOf: 'FINISHED GOODS',
            subPartOf: 'PET STRAP',
            rollWidth: spec.width,
            thickness: spec.thickness,
            rollSurface: spec.surface,
            rollWeight: spec.billedWeight,
            color: spec.color || 'Green',
            grade: 'High Tensile (A-Grade)',
            maintainStock: true,
            includeInManufacturing: true,
            tags: 'PET STRAP, FINISHED GOODS, AUTO CREATED'
          }
        });

        createdSkus.push(newProd.sku);
        console.log(`Auto-added PET Strap product to Master: ${newProd.sku} - ${newProd.name}`);
      }
    }
  } catch (err) {
    console.error('Error auto-creating PET strap products in Product Master:', err);
  }

  return createdSkus;
}

// GET /api/weighment-ledger - Fetch weighing ledger records with server-side pagination & filtering
router.get('/', async (req, res) => {
  try {
    const {
      page = '1',
      limit = '20',
      search,
      date,
      machineNo,
      shift,
      rollGrade,
      productionOrderNo,
      all,
      sortBy = 'createdAt',
      sortOrder = 'desc'
    } = req.query;

    const where: any = {};
    if (machineNo) {
      where.machineNo = String(machineNo);
    }
    if (shift) {
      where.shift = String(shift).toUpperCase();
    }
    if (rollGrade) {
      where.rollGrade = String(rollGrade);
    }
    if (productionOrderNo) {
      const poQuery = String(productionOrderNo).trim();
      if (poQuery.toUpperCase() === 'PLANT STOCK' || poQuery.toUpperCase() === 'UNASSIGNED') {
        where.OR = [
          { productionOrderId: null },
          { productionOrderId: '' }
        ];
      } else {
        where.productionOrderId = { contains: poQuery, mode: 'insensitive' };
      }
    }
    if (date) {
      const startOfDay = new Date(String(date));
      startOfDay.setHours(0, 0, 0, 0);
      const endOfDay = new Date(String(date));
      endOfDay.setHours(23, 59, 59, 999);
      where.createdAt = {
        gte: startOfDay,
        lte: endOfDay
      };
    }

    if (search && String(search).trim()) {
      const s = String(search).trim();
      where.OR = [
        { rollStickerCode: { contains: s, mode: 'insensitive' } },
        { ginningStickerCode: { contains: s, mode: 'insensitive' } },
        { productName: { contains: s, mode: 'insensitive' } },
        { sizeDimensions: { contains: s, mode: 'insensitive' } },
        { productionOrderId: { contains: s, mode: 'insensitive' } },
        { operatorName: { contains: s, mode: 'insensitive' } },
        { machineNo: { contains: s, mode: 'insensitive' } },
        { notes: { contains: s, mode: 'insensitive' } }
      ];
    }

    const orderDirection = String(sortOrder).toLowerCase() === 'asc' ? 'asc' : 'desc';
    const orderField = String(sortBy);

    const buildSummary = async () => {
      const [overallAgg, giveawayAgg, savedAgg, gradeAgg] = await Promise.all([
        prisma.weighmentLedgerEntry.aggregate({
          where,
          _sum: { billedWeightKg: true, actualNetWeightKg: true, giveawayWeightKg: true },
          _count: true
        }),
        prisma.weighmentLedgerEntry.aggregate({
          where: { AND: [where, { giveawayWeightKg: { gt: 0 } }] },
          _sum: { giveawayWeightKg: true },
          _count: true
        }),
        prisma.weighmentLedgerEntry.aggregate({
          where: { AND: [where, { giveawayWeightKg: { lt: 0 } }] },
          _sum: { giveawayWeightKg: true },
          _count: true
        }),
        prisma.weighmentLedgerEntry.groupBy({
          by: ['rollGrade'],
          where,
          _sum: { billedWeightKg: true, actualNetWeightKg: true },
          _count: true
        })
      ]);

      const totalBilledKg = Number((overallAgg._sum.billedWeightKg || 0).toFixed(2));
      const totalActualNetKg = Number((overallAgg._sum.actualNetWeightKg || 0).toFixed(2));
      const totalGiveawayKg = Number((giveawayAgg._sum.giveawayWeightKg || 0).toFixed(2));
      const totalSavedKg = Number(Math.abs(savedAgg._sum.giveawayWeightKg || 0).toFixed(2));
      const netVarianceKg = Number((totalActualNetKg - totalBilledKg).toFixed(2));

      let gradeAKg = 0, gradeACount = 0, gradeBKg = 0, gradeBCount = 0, gradeCKg = 0, gradeCCount = 0;
      for (const g of gradeAgg) {
        const normalizedGrade = String(g.rollGrade || '').toUpperCase().replace(/[^A-Z]/g, '');
        if (normalizedGrade === 'GRADEA' || normalizedGrade === 'A') {
          gradeAKg += Number(g._sum.billedWeightKg || 0);
          gradeACount += g._count;
        } else if (normalizedGrade === 'GRADEB' || normalizedGrade === 'B') {
          gradeBKg += Number(g._sum.billedWeightKg || 0);
          gradeBCount += g._count;
        } else if (normalizedGrade === 'GRADEC' || normalizedGrade === 'C') {
          gradeCKg += Number(g._sum.actualNetWeightKg || 0);
          gradeCCount += g._count;
        }
      }
      gradeAKg = Number(gradeAKg.toFixed(2));
      gradeBKg = Number(gradeBKg.toFixed(2));
      gradeCKg = Number(gradeCKg.toFixed(2));

      const totalRolls = overallAgg._count;
      const giveawayRollCount = giveawayAgg._count;
      const savedRollCount = savedAgg._count;
      const exactRollCount = Math.max(0, totalRolls - giveawayRollCount - savedRollCount);

      return {
        totalRolls,
        totalBilledKg,
        totalActualNetKg,
        totalGiveawayKg,
        giveawayRollCount,
        totalSavedKg,
        savedRollCount,
        exactRollCount,
        netVarianceKg,
        gradeAKg,
        gradeACount,
        gradeBKg,
        gradeBCount,
        gradeCKg,
        gradeCCount
      };
    };

    // If 'all=true' is explicitly requested (e.g. for full Excel / CSV export)
    if (all === 'true') {
      const [entries, summary] = await Promise.all([
        prisma.weighmentLedgerEntry.findMany({
          where,
          orderBy: { [orderField]: orderDirection }
        }),
        buildSummary()
      ]);
      return res.json({
        success: true,
        data: entries,
        total: entries.length,
        summary
      });
    }

    const pageNum = Math.max(1, parseInt(String(page), 10) || 1);
    const limitNum = Math.max(1, Math.min(500, parseInt(String(limit), 10) || 20));
    const skip = (pageNum - 1) * limitNum;

    const [total, entries, summary] = await Promise.all([
      prisma.weighmentLedgerEntry.count({ where }),
      prisma.weighmentLedgerEntry.findMany({
        where,
        skip,
        take: limitNum,
        orderBy: { [orderField]: orderDirection }
      }),
      buildSummary()
    ]);

    res.json({
      success: true,
      data: entries,
      summary,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum)
      }
    });
  } catch (error: any) {
    console.error('Error fetching weighment ledger entries:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// GET /api/weighment-ledger/order-summary - Per-Production Order Giveaway & Saved breakdown
router.get('/order-summary', async (_req, res) => {
  try {
    const [rows, orders] = await Promise.all([
      prisma.$queryRaw<Array<{
        orderKey: string;
        totalRolls: number;
        totalBilledKg: number;
        totalActualNetKg: number;
        totalGiveawayKg: number;
        giveawayRollCount: number;
        totalSavedKg: number;
        savedRollCount: number;
        exactRollCount: number;
        netVarianceKg: number;
        lastWeighedAt: Date;
      }>>`
        SELECT
          COALESCE(NULLIF(TRIM("productionOrderId"), ''), 'Plant Stock') AS "orderKey",
          COUNT(*)::int AS "totalRolls",
          ROUND(COALESCE(SUM("billedWeightKg"), 0)::numeric, 2)::float8 AS "totalBilledKg",
          ROUND(COALESCE(SUM("actualNetWeightKg"), 0)::numeric, 2)::float8 AS "totalActualNetKg",
          ROUND(COALESCE(SUM(CASE WHEN COALESCE("giveawayWeightKg", "actualNetWeightKg" - "billedWeightKg") > 0.0001 THEN COALESCE("giveawayWeightKg", "actualNetWeightKg" - "billedWeightKg") ELSE 0 END), 0)::numeric, 2)::float8 AS "totalGiveawayKg",
          COUNT(*) FILTER (WHERE COALESCE("giveawayWeightKg", "actualNetWeightKg" - "billedWeightKg") > 0.0001)::int AS "giveawayRollCount",
          ROUND(COALESCE(SUM(CASE WHEN COALESCE("giveawayWeightKg", "actualNetWeightKg" - "billedWeightKg") < -0.0001 THEN ABS(COALESCE("giveawayWeightKg", "actualNetWeightKg" - "billedWeightKg")) ELSE 0 END), 0)::numeric, 2)::float8 AS "totalSavedKg",
          COUNT(*) FILTER (WHERE COALESCE("giveawayWeightKg", "actualNetWeightKg" - "billedWeightKg") < -0.0001)::int AS "savedRollCount",
          COUNT(*) FILTER (WHERE ABS(COALESCE("giveawayWeightKg", "actualNetWeightKg" - "billedWeightKg")) <= 0.0001)::int AS "exactRollCount",
          ROUND(COALESCE(SUM("actualNetWeightKg" - "billedWeightKg"), 0)::numeric, 2)::float8 AS "netVarianceKg",
          MAX("createdAt") AS "lastWeighedAt"
        FROM "WeighmentLedgerEntry"
        GROUP BY 1
        ORDER BY
          CASE WHEN COALESCE(NULLIF(TRIM("productionOrderId"), ''), 'Plant Stock') = 'Plant Stock' THEN 1 ELSE 0 END ASC,
          MAX("createdAt") DESC
      `,
      prisma.productionOrder.findMany({
        select: {
          id: true,
          orderNumber: true,
          customerName: true,
          client: { select: { companyName: true } }
        }
      })
    ]);

    const orderMetaMap = new Map<string, { orderNumber: string; customerName: string }>();
    for (const o of orders) {
      const customerName = o.customerName || o.client?.companyName || '';
      if (o.orderNumber) {
        orderMetaMap.set(o.orderNumber.toUpperCase(), { orderNumber: o.orderNumber, customerName });
      }
      orderMetaMap.set(o.id.toUpperCase(), { orderNumber: o.orderNumber || o.id, customerName });
    }

    const data = rows.map(r => {
      const meta = orderMetaMap.get(r.orderKey.toUpperCase());
      return {
        productionOrderId: r.orderKey,
        orderNumber: r.orderKey === 'Plant Stock' ? 'Plant Stock' : (meta?.orderNumber || r.orderKey),
        customerName: r.orderKey === 'Plant Stock' ? 'Unassigned Plant Stock' : (meta?.customerName || ''),
        totalRolls: Number(r.totalRolls) || 0,
        totalBilledKg: Number(r.totalBilledKg) || 0,
        totalActualNetKg: Number(r.totalActualNetKg) || 0,
        totalGiveawayKg: Number(r.totalGiveawayKg) || 0,
        giveawayRollCount: Number(r.giveawayRollCount) || 0,
        totalSavedKg: Number(r.totalSavedKg) || 0,
        savedRollCount: Number(r.savedRollCount) || 0,
        exactRollCount: Number(r.exactRollCount) || 0,
        netVarianceKg: Number(r.netVarianceKg) || 0,
        lastWeighedAt: r.lastWeighedAt
      };
    });

    res.json({ success: true, data });
  } catch (error: any) {
    console.error('Error building order-wise weighment summary:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * Resolves existing roll counts & highest suffix per Production Order (matching orderNumber or id).
 */
async function resolveOrderRollStats(rawOrderIds: string[]) {
  const cleaned = Array.from(new Set(rawOrderIds.map((v) => String(v || '').trim()).filter(Boolean)));
  const stats = new Map<string, { canonicalOrderNo: string; existingCount: number; maxSuffix: number }>();
  const inputToCanonical = new Map<string, string>();
  if (cleaned.length === 0) return { stats, inputToCanonical };

  const orders = await prisma.productionOrder.findMany({
    where: {
      OR: [
        { orderNumber: { in: cleaned, mode: 'insensitive' } },
        { id: { in: cleaned } }
      ]
    },
    select: { id: true, orderNumber: true }
  });

  const inputToCanonical = new Map<string, string>();
  const allCandidateKeys = new Set<string>();

  for (const input of cleaned) {
    const matched = orders.find(
      (o) =>
        (o.orderNumber && o.orderNumber.toUpperCase() === input.toUpperCase()) ||
        o.id === input
    );
    const canonical = matched?.orderNumber || input;
    inputToCanonical.set(input.toUpperCase(), canonical);
    allCandidateKeys.add(input);
    if (matched?.id) {
      allCandidateKeys.add(matched.id);
      inputToCanonical.set(matched.id.toUpperCase(), canonical);
    }
    if (matched?.orderNumber) {
      allCandidateKeys.add(matched.orderNumber);
      inputToCanonical.set(matched.orderNumber.toUpperCase(), canonical);
    }
    stats.set(canonical.toUpperCase(), {
      canonicalOrderNo: canonical,
      existingCount: 0,
      maxSuffix: 0
    });
  }

  const existingRows = await prisma.weighmentLedgerEntry.findMany({
    where: {
      OR: Array.from(allCandidateKeys).map((key) => ({
        productionOrderId: { equals: key, mode: 'insensitive' }
      }))
    },
    select: {
      productionOrderId: true,
      manualSuffix: true,
      rollStickerCode: true
    }
  });

  for (const row of existingRows) {
    const rawKey = String(row.productionOrderId || '').trim().toUpperCase();
    const canonical = inputToCanonical.get(rawKey) || String(row.productionOrderId || '').trim();
    const bucket = stats.get(canonical.toUpperCase());
    if (!bucket) continue;

    bucket.existingCount += 1;
    const parsedManual = row.manualSuffix ? parseInt(String(row.manualSuffix).replace(/\D+/g, ''), 10) : NaN;
    if (!Number.isNaN(parsedManual) && parsedManual > bucket.maxSuffix) {
      bucket.maxSuffix = parsedManual;
    } else if (row.rollStickerCode && row.rollStickerCode.length > 6) {
      const trailing = parseInt(row.rollStickerCode.slice(6).replace(/\D+/g, ''), 10);
      if (!Number.isNaN(trailing) && trailing > bucket.maxSuffix) {
        bucket.maxSuffix = trailing;
      }
    }
  }

  return { stats, inputToCanonical };
}

// GET /api/weighment-ledger/next-roll-number - Auto-increment roll suffix per Production Order
router.get('/next-roll-number', async (req, res) => {
  try {
    const rawOrderId = typeof req.query.productionOrderId === 'string' ? req.query.productionOrderId.trim() : '';
    const stickerPrefix = typeof req.query.stickerPrefix === 'string' ? req.query.stickerPrefix.trim().toUpperCase().slice(0, 6) : '';

    if (!rawOrderId) {
      return res.json({
        success: true,
        productionOrderId: '',
        existingCount: 0,
        maxSuffix: 0,
        orderNextRollNo: 1,
        nextRollNo: 1
      });
    }

    const resolved = await resolveOrderRollStats([rawOrderId]);
    let canonical = rawOrderId;
    let existingCount = 0;
    let maxSuffix = 0;

    if (resolved && !(resolved instanceof Map)) {
      canonical = resolved.inputToCanonical.get(rawOrderId.toUpperCase()) || rawOrderId;
      const bucket = resolved.stats.get(canonical.toUpperCase());
      if (bucket) {
        existingCount = bucket.existingCount;
        maxSuffix = bucket.maxSuffix;
      }
    }

    const orderNextRollNo = Math.max(existingCount, maxSuffix) + 1;
    let nextRollNo = orderNextRollNo;

    // Ensure unique rollStickerCode if a prefix collision exists for the current date/machine/shift
    if (stickerPrefix) {
      const prefixRows = await prisma.weighmentLedgerEntry.findMany({
        where: {
          rollStickerCode: { startsWith: stickerPrefix, mode: 'insensitive' }
        },
        select: { rollStickerCode: true }
      });
      const usedCodes = new Set(prefixRows.map((r) => String(r.rollStickerCode || '').toUpperCase()));
      while (usedCodes.has(`${stickerPrefix}${nextRollNo}`)) {
        nextRollNo += 1;
      }
    }

    return res.json({
      success: true,
      productionOrderId: canonical,
      existingCount,
      maxSuffix,
      orderNextRollNo,
      nextRollNo
    });
  } catch (error: any) {
    console.error('Error computing next roll number:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// POST /api/weighment-ledger/order-roll-counters - Batch lookup starting roll numbers for bulk upload preview
router.post('/order-roll-counters', async (req, res) => {
  try {
    const orderIds: string[] = Array.isArray(req.body?.productionOrderIds) ? req.body.productionOrderIds : [];
    const prefixes: string[] = Array.isArray(req.body?.stickerPrefixes)
      ? Array.from(new Set(req.body.stickerPrefixes.map((p: any) => String(p || '').trim().toUpperCase().slice(0, 6)).filter(Boolean)))
      : [];

    const counters: Record<string, { productionOrderId: string; existingCount: number; maxSuffix: number; orderNextRollNo: number }> = {};

    if (orderIds.length > 0) {
      const resolved = await resolveOrderRollStats(orderIds);
      if (resolved && !(resolved instanceof Map)) {
        for (const raw of orderIds) {
          const clean = String(raw || '').trim();
          if (!clean) continue;
          const canonical = resolved.inputToCanonical.get(clean.toUpperCase()) || clean;
          const bucket = resolved.stats.get(canonical.toUpperCase());
          const existingCount = bucket?.existingCount || 0;
          const maxSuffix = bucket?.maxSuffix || 0;
          counters[clean] = {
            productionOrderId: canonical,
            existingCount,
            maxSuffix,
            orderNextRollNo: Math.max(existingCount, maxSuffix) + 1
          };
        }
      }
    }

    let usedStickerCodes: string[] = [];
    if (prefixes.length > 0) {
      const prefixRows = await prisma.weighmentLedgerEntry.findMany({
        where: {
          OR: prefixes.map((prefix) => ({
            rollStickerCode: { startsWith: prefix, mode: 'insensitive' }
          }))
        },
        select: { rollStickerCode: true }
      });
      usedStickerCodes = prefixRows.map((r) => String(r.rollStickerCode || '').toUpperCase());
    }

    return res.json({ success: true, counters, usedStickerCodes });
  } catch (error: any) {
    console.error('Error resolving batch order roll counters:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// PATCH /api/weighment-ledger/assign-order - Assign or clear Production Order ID on one or many rolls
router.patch('/assign-order', async (req, res) => {
  try {
    const { ids, id, productionOrderId } = req.body;
    const targetIds: string[] = Array.isArray(ids)
      ? ids.map((v: any) => String(v)).filter(Boolean)
      : id
      ? [String(id)]
      : [];

    if (targetIds.length === 0) {
      return res.status(400).json({ success: false, message: 'Please select at least one roll record.' });
    }

    const rawOrder = productionOrderId ? String(productionOrderId).trim() : '';
    const cleanOrderId = !rawOrder || rawOrder.toUpperCase() === 'PLANT STOCK' ? null : rawOrder;

    const result = await prisma.weighmentLedgerEntry.updateMany({
      where: { id: { in: targetIds } },
      data: { productionOrderId: cleanOrderId }
    });

    res.json({
      success: true,
      count: result.count,
      productionOrderId: cleanOrderId,
      message: cleanOrderId
        ? `Linked ${result.count} roll(s) to ${cleanOrderId}.`
        : `Cleared Production Order link on ${result.count} roll(s).`
    });
  } catch (error: any) {
    console.error('Error assigning Production Order to weighments:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// POST /api/weighment-ledger/bulk - Bulk add weighment entries with required PO & per-order auto-increment
router.post('/bulk', async (req, res) => {
  try {
    const { entries } = req.body;
    if (!Array.isArray(entries) || entries.length === 0) {
      return res.status(400).json({ success: false, message: 'No entries provided for bulk upload.' });
    }

    // 1. Validate that every row carries a non-empty Production Order ID
    const missingPoIdx = entries.findIndex((item: any) => {
      const po = String(item?.productionOrderId || item?.productionOrderNo || '').trim();
      return !po || po.toUpperCase() === 'PLANT STOCK';
    });
    if (missingPoIdx !== -1) {
      return res.status(400).json({
        success: false,
        message: `Production Order ID is required for all rolls in Bulk Upload (missing at row #${missingPoIdx + 1}).`
      });
    }

    // 2. Load existing per-order roll counters and used sticker prefixes from PostgreSQL
    const orderIdsInBatch = entries.map((item: any) => String(item.productionOrderId || item.productionOrderNo).trim());
    const resolved = await resolveOrderRollStats(orderIdsInBatch);
    const orderMaxCounter = new Map<string, number>();
    const inputToCanonical = resolved && !(resolved instanceof Map) ? resolved.inputToCanonical : new Map<string, string>();
    if (resolved && !(resolved instanceof Map)) {
      for (const [keyUpper, stat] of resolved.stats.entries()) {
        orderMaxCounter.set(keyUpper, Math.max(stat.existingCount, stat.maxSuffix));
      }
    }

    const prefixes = Array.from(
      new Set(
        entries
          .map((item: any) => String(item.rollStickerCode || '').trim().toUpperCase().slice(0, 6))
          .filter((p: string) => p.length >= 6)
      )
    );
    const existingStickerRows =
      prefixes.length > 0
        ? await prisma.weighmentLedgerEntry.findMany({
            where: {
              OR: prefixes.map((prefix) => ({
                rollStickerCode: { startsWith: prefix, mode: 'insensitive' }
              }))
            },
            select: { rollStickerCode: true }
          })
        : [];
    const usedStickerCodes = new Set(existingStickerRows.map((r) => String(r.rollStickerCode || '').toUpperCase()));

    // 3. Assign server-verified auto-incrementing roll numbers per Production Order
    const formattedData = entries.map((item: any) => {
      const rawPo = String(item.productionOrderId || item.productionOrderNo).trim();
      const canonicalPo = inputToCanonical.get(rawPo.toUpperCase()) || rawPo;
      const poKey = canonicalPo.toUpperCase();

      let nextRollNo = (orderMaxCounter.get(poKey) || 0) + 1;
      const rawCode = String(item.rollStickerCode || '').trim().toUpperCase();
      const prefix6 = rawCode.length >= 6 ? rawCode.slice(0, 6) : `ROL${String(Date.now()).slice(-3)}`;

      while (usedStickerCodes.has(`${prefix6}${nextRollNo}`)) {
        nextRollNo += 1;
      }

      const finalRollCode = `${prefix6}${nextRollNo}`;
      usedStickerCodes.add(finalRollCode);
      orderMaxCounter.set(poKey, nextRollNo);

      const rawGinning = String(item.ginningStickerCode || '').trim().toUpperCase();
      const finalGinningCode =
        rawGinning.length >= 12 ? `${rawGinning.slice(0, 12)}${nextRollNo}` : finalRollCode;

      const grossWeightKg = Number(item.grossWeightKg) || 0;
      const tareWeightKg = Number(item.tareWeightKg) || 0;
      const actualNetWeightKg =
        item.actualNetWeightKg !== undefined
          ? Number(item.actualNetWeightKg) || 0
          : Number(Math.max(0, grossWeightKg - tareWeightKg).toFixed(2));
      const billedWeightKg = Number(item.billedWeightKg) || 0;
      const giveawayWeightKg =
        item.giveawayWeightKg !== undefined
          ? Number(item.giveawayWeightKg) || 0
          : Number((actualNetWeightKg - billedWeightKg).toFixed(2));

      return {
        rollStickerCode: finalRollCode,
        ginningStickerCode: finalGinningCode,
        productionOrderId: canonicalPo,
        machineNo:
          item.machineNo ||
          item.machineCode ||
          (finalRollCode.startsWith('D')
            ? 'EXT-04'
            : finalRollCode.startsWith('C')
            ? 'EXT-03'
            : finalRollCode.startsWith('B')
            ? 'EXT-02'
            : 'EXT-01'),
        productName: item.productName || item.finishedGoodName || 'PET Strap Roll',
        sizeDimensions: item.sizeDimensions || item.finishedGoodSku || '',
        color: item.color || 'Green',
        rollGrade:
          item.rollGrade === 'Grade B' || item.rollGrade === 'GRADE_B'
            ? 'GRADE_B'
            : item.rollGrade === 'Grade C' || item.rollGrade === 'GRADE_C'
            ? 'GRADE_C'
            : 'GRADE_A',
        grossWeightKg,
        tareWeightKg,
        actualNetWeightKg,
        billedWeightKg,
        giveawayWeightKg,
        strapLengthMeters: Number(item.strapLengthMeters) || 1000,
        shift: String(item.shift || 'D').toUpperCase().charAt(0) === 'N' ? 'N' : 'D',
        manualSuffix: String(nextRollNo),
        operatorName: item.operatorName || 'Plant Operator',
        notes: item.notes || canonicalPo,
        createdAt: item.createdAt ? new Date(item.createdAt) : new Date()
      };
    });

    // Auto-create any missing PET Strap sizes in Product Master data
    const createdProductSkus = await ensurePetStrapProductsExist(formattedData);

    // Process in batches of 500
    const batchSize = 500;
    let totalCreated = 0;
    for (let i = 0; i < formattedData.length; i += batchSize) {
      const batch = formattedData.slice(i, i + batchSize);
      const result = await prisma.weighmentLedgerEntry.createMany({
        data: batch,
        skipDuplicates: true
      });
      totalCreated += result.count;
    }

    return res.json({
      success: true,
      count: totalCreated,
      totalReceived: formattedData.length,
      autoCreatedProducts: createdProductSkus,
      message: `Successfully stored ${totalCreated} production roll records in the database.${
        createdProductSkus.length > 0
          ? ` Auto-added ${createdProductSkus.length} new PET strap size(s) (${createdProductSkus.join(', ')}) to Product Master.`
          : ''
      }`
    });
  } catch (error: any) {
    console.error('Error in bulk weighment creation:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// POST /api/weighment-ledger - Add a new weighment entry
router.post('/', async (req, res) => {
  try {
    const {
      rollStickerCode,
      ginningStickerCode,
      productionOrderId,
      machineNo,
      productName,
      sizeDimensions,
      color,
      rollGrade,
      grossWeightKg,
      tareWeightKg,
      actualNetWeightKg,
      billedWeightKg,
      giveawayWeightKg,
      strapLengthMeters,
      shift,
      manualSuffix,
      operatorName,
      notes
    } = req.body;

    // Auto-create PET strap size in Product Master if not present
    await ensurePetStrapProductsExist([{
      productName,
      sizeDimensions,
      color,
      billedWeightKg
    }]);

    const newEntry = await prisma.weighmentLedgerEntry.create({
      data: {
        rollStickerCode,
        ginningStickerCode,
        productionOrderId,
        machineNo,
        productName: productName || 'PET Strap Roll',
        sizeDimensions: sizeDimensions || '',
        color: color || 'Green',
        rollGrade: rollGrade || 'GRADE_A',
        grossWeightKg: Number(grossWeightKg),
        tareWeightKg: Number(tareWeightKg),
        actualNetWeightKg: Number(actualNetWeightKg),
        billedWeightKg: Number(billedWeightKg),
        giveawayWeightKg: Number(giveawayWeightKg),
        strapLengthMeters: Number(strapLengthMeters),
        shift: shift || 'D',
        manualSuffix: manualSuffix || '1',
        operatorName,
        notes
      }
    });

    res.json({
      success: true,
      data: newEntry,
      message: 'Weighment record saved to database successfully.'
    });
  } catch (error: any) {
    console.error('Error creating weighment entry:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// DELETE /api/weighment-ledger/:id - Delete a weighment entry
router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    await prisma.weighmentLedgerEntry.delete({
      where: { id }
    });

    res.json({
      success: true,
      message: 'Entry deleted from database successfully.'
    });
  } catch (error: any) {
    console.error('Error deleting weighment entry:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
