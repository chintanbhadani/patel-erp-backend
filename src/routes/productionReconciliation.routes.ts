import { Router, Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { classifyMaterialGrade } from './bom.routes';

const router = Router();
const prisma = new PrismaClient();

type MachineLetter = 'A' | 'B' | 'C' | 'D';
const MACHINE_META: Record<MachineLetter, { letter: MachineLetter; code: string; name: string }> = {
  A: { letter: 'A', code: 'EXT-01', name: 'Machine A (EXT-01)' },
  B: { letter: 'B', code: 'EXT-02', name: 'Machine B (EXT-02)' },
  C: { letter: 'C', code: 'EXT-03', name: 'Machine C (EXT-03)' },
  D: { letter: 'D', code: 'EXT-04', name: 'Machine D (EXT-04)' }
};

function normalizeMachineLetter(machineStr?: string | null, rollStickerCode?: string | null): MachineLetter {
  const m = String(machineStr || '').trim().toUpperCase();
  const r = String(rollStickerCode || '').trim().toUpperCase();
  if (m === 'B' || m === 'EXT-02' || m === 'M-02' || m.includes('MACHINE B') || m.includes('MACHINE 2') || m.includes('LINE B') || r.startsWith('B')) {
    return 'B';
  }
  if (m === 'C' || m === 'EXT-03' || m === 'M-03' || m.includes('MACHINE C') || m.includes('MACHINE 3') || m.includes('LINE C') || r.startsWith('C')) {
    return 'C';
  }
  if (m === 'D' || m === 'EXT-04' || m === 'M-04' || m.includes('MACHINE D') || m.includes('MACHINE 4') || m.includes('LINE D') || r.startsWith('D')) {
    return 'D';
  }
  return 'A';
}

function emptyGrades() {
  return { F: 0, V: 0, G: 0, M: 0, E: 0 };
}

function roundGrades(g: Record<'F' | 'V' | 'G' | 'M' | 'E', number>) {
  return {
    F: Number(g.F.toFixed(2)),
    V: Number(g.V.toFixed(2)),
    G: Number(g.G.toFixed(2)),
    M: Number(g.M.toFixed(2)),
    E: Number(g.E.toFixed(2))
  };
}

function extractPoFromText(text?: string | null): string {
  const match = String(text || '').match(/\b(?:PO|PSPL\/PO)[\/\-][A-Z0-9\-\/]+\b/i);
  return match ? match[0].toUpperCase() : '';
}

function isScrapRollGrade(rollGrade?: string | null): boolean {
  const s = String(rollGrade || '').trim().toUpperCase();
  return s === 'GRADE_C' || s === 'GRADE C' || s.includes('SCRAP') || s.includes('WASTE');
}

function getItemWeightKg(item: any): number {
  return (
    Number(item.totalWt) ||
    (Number(item.netWtArticles) > 0 && Number(item.quantity) > 0
      ? Number(item.netWtArticles) * Number(item.quantity)
      : Number(item.netWtArticles) > 0 && Number(item.noOfArticles) > 0
      ? Number(item.netWtArticles) * Number(item.noOfArticles)
      : Number(item.actualProducedQty) || Number(item.quantity) || 0)
  );
}

function parsePeriodQuery(query: any): {
  isAllTime: boolean;
  rangeStart?: Date;
  rangeEnd?: Date;
  periodLabel: string;
} {
  const { all, month, startDate, endDate } = query;
  if (all === 'true' || all === '1' || month === 'ALL') {
    return { isAllTime: true, periodLabel: 'All Time' };
  }

  if (startDate && endDate && typeof startDate === 'string' && typeof endDate === 'string') {
    const [sY, sM, sD] = startDate.split('-').map(Number);
    const [eY, eM, eD] = endDate.split('-').map(Number);
    if (sY && sM && sD && eY && eM && eD) {
      return {
        isAllTime: false,
        rangeStart: new Date(Date.UTC(sY, sM - 1, sD, 0, 0, 0, 0)),
        rangeEnd: new Date(Date.UTC(eY, eM - 1, eD, 23, 59, 59, 999)),
        periodLabel: `${startDate} to ${endDate}`
      };
    }
  }

  if (month && typeof month === 'string' && /^\d{4}-\d{2}$/.test(month)) {
    const [y, m] = month.split('-').map(Number);
    const daysInMonth = new Date(y, m, 0).getDate();
    return {
      isAllTime: false,
      rangeStart: new Date(Date.UTC(y, m - 1, 1, 0, 0, 0, 0)),
      rangeEnd: new Date(Date.UTC(y, m - 1, daysInMonth, 23, 59, 59, 999)),
      periodLabel: month
    };
  }

  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  const daysInMonth = new Date(y, m, 0).getDate();
  return {
    isAllTime: false,
    rangeStart: new Date(Date.UTC(y, m - 1, 1, 0, 0, 0, 0)),
    rangeEnd: new Date(Date.UTC(y, m - 1, daysInMonth, 23, 59, 59, 999)),
    periodLabel: `${y}-${String(m).padStart(2, '0')}`
  };
}

/**
 * GET /api/production-reconciliation
 * Full BOM vs Actual Cross-Verification, Closed-Loop Mass Balance, Per-Order Report & Per-Machine Report
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const period = parsePeriodQuery(req.query);
    const machineFilter =
      typeof req.query.machine === 'string' && ['A', 'B', 'C', 'D'].includes(req.query.machine.toUpperCase())
        ? (req.query.machine.toUpperCase() as MachineLetter)
        : null;
    const poFilter = typeof req.query.productionOrderId === 'string' ? req.query.productionOrderId.trim() : '';

    const dateFilter = period.isAllTime ? undefined : { gte: period.rangeStart, lte: period.rangeEnd };

    const [orders, boms, feedingLogs, weighments, qcReports, grinderLogs, plantLogs] = await Promise.all([
      prisma.productionOrder.findMany({
        include: {
          items: true,
          client: { select: { companyName: true } }
        },
        orderBy: { createdAt: 'desc' }
      }),
      prisma.bom.findMany({
        include: { items: true },
        orderBy: { updatedAt: 'desc' }
      }),
      prisma.rawMaterialFeedingLog.findMany({
        where: dateFilter ? { date: dateFilter } : undefined,
        include: { items: true },
        orderBy: { date: 'asc' }
      }),
      prisma.weighmentLedgerEntry.findMany({
        where: dateFilter ? { createdAt: dateFilter } : undefined,
        orderBy: { createdAt: 'asc' }
      }),
      prisma.machineQcReport.findMany({
        where: dateFilter ? { date: dateFilter } : undefined,
        include: { readings: true },
        orderBy: { date: 'asc' }
      }),
      prisma.grinderLogEntry.findMany({
        where: dateFilter ? { date: dateFilter } : undefined,
        orderBy: { date: 'asc' }
      }),
      prisma.dailyPlantLog.findMany({
        where: dateFilter ? { date: dateFilter } : undefined,
        include: { materialConsumptions: true, wastage: true, ancillaries: true },
        orderBy: { date: 'asc' }
      })
    ]);

    // Map PO keys (both id and orderNumber) -> canonical PO
    const poByKey = new Map<string, typeof orders[0]>();
    for (const o of orders) {
      poByKey.set(o.id.toUpperCase(), o);
      if (o.orderNumber) {
        poByKey.set(o.orderNumber.trim().toUpperCase(), o);
      }
    }

    const resolveCanonicalPoKey = (rawPo?: string | null, fallbackRemarks?: string | null): string => {
      const candidate = String(rawPo || '').trim() || extractPoFromText(fallbackRemarks);
      if (!candidate || candidate.toUpperCase() === 'PLANT STOCK' || candidate.toUpperCase() === 'UNASSIGNED') {
        return 'UNASSIGNED';
      }
      const matched = poByKey.get(candidate.toUpperCase());
      return matched?.orderNumber || matched?.id || candidate;
    };

    // Per-Machine Accumulator
    const machineAccum: Record<MachineLetter, {
      letter: MachineLetter;
      code: string;
      name: string;
      totalFedKg: number;
      fedByGrade: Record<'F' | 'V' | 'G' | 'M' | 'E', number>;
      feedingRunsCount: number;
      finishedOutputKg: number;
      billedKg: number;
      giveawayKg: number;
      rollCount: number;
      recordedRegrindableScrapKg: number;
      recordedNonReusableWasteKg: number;
      gradeCScrapKg: number;
      wastageReasons: Map<string, number>;
      qcInspections: number;
      qcPassed: number;
      qcConditional: number;
      qcRejected: number;
      ordersMap: Map<string, { orderNumber: string; fedKg: number; outputKg: number; recordedScrapKg: number }>;
      weighedPoSet: Set<string>;
    }> = {
      A: createMachineBucket('A'),
      B: createMachineBucket('B'),
      C: createMachineBucket('C'),
      D: createMachineBucket('D')
    };

    function createMachineBucket(letter: MachineLetter) {
      return {
        ...MACHINE_META[letter],
        totalFedKg: 0,
        fedByGrade: emptyGrades(),
        feedingRunsCount: 0,
        finishedOutputKg: 0,
        billedKg: 0,
        giveawayKg: 0,
        rollCount: 0,
        recordedRegrindableScrapKg: 0,
        recordedNonReusableWasteKg: 0,
        gradeCScrapKg: 0,
        wastageReasons: new Map<string, number>(),
        qcInspections: 0,
        qcPassed: 0,
        qcConditional: 0,
        qcRejected: 0,
        ordersMap: new Map(),
        weighedPoSet: new Set<string>()
      };
    }

    // Per-Order Accumulator
    type OrderBucket = {
      orderNumber: string;
      orderId: string | null;
      customerName: string;
      status: string;
      orderDate: string | null;
      targetOutputKg: number;
      plannedTotalKg: number;
      plannedScrapAllowanceKg: number;
      plannedByGrade: Record<'F' | 'V' | 'G' | 'M' | 'E', number>;
      bomMatchedCount: number;
      totalItemsCount: number;
      bomNumbers: Set<string>;
      fedKg: number;
      fedByGrade: Record<'F' | 'V' | 'G' | 'M' | 'E', number>;
      feedingLogCount: number;
      machinesUsed: Set<MachineLetter>;
      weighedGoodKg: number;
      completedFallbackKg: number;
      billedKg: number;
      giveawayKg: number;
      rollCount: number;
      regrindableScrapKg: number;
      nonReusableWasteKg: number;
      gradeCScrapKg: number;
      wastageReasons: Set<string>;
      qcInspections: number;
      qcPassed: number;
      qcConditional: number;
      qcRejected: number;
      grinderRegrindKg: number;
      grinderDustKg: number;
      weighedMachines: Set<MachineLetter>;
    };

    const orderBuckets = new Map<string, OrderBucket>();
    const ensureOrderBucket = (poKey: string): OrderBucket => {
      const upper = poKey.toUpperCase();
      if (orderBuckets.has(upper)) return orderBuckets.get(upper)!;
      const po = poByKey.get(upper);
      const bucket: OrderBucket = {
        orderNumber: po?.orderNumber || poKey,
        orderId: po?.id || null,
        customerName: po ? (po.customerName || po.client?.companyName || '') : 'Unassigned / Plant Stock',
        status: po?.status || 'Unlinked',
        orderDate: po?.orderSheetDate ? po.orderSheetDate.toISOString().slice(0, 10) : null,
        targetOutputKg: 0,
        plannedTotalKg: 0,
        plannedScrapAllowanceKg: 0,
        plannedByGrade: emptyGrades(),
        bomMatchedCount: 0,
        totalItemsCount: po?.items?.length || 0,
        bomNumbers: new Set<string>(),
        fedKg: 0,
        fedByGrade: emptyGrades(),
        feedingLogCount: 0,
        machinesUsed: new Set<MachineLetter>(),
        weighedGoodKg: 0,
        completedFallbackKg: 0,
        billedKg: 0,
        giveawayKg: 0,
        rollCount: 0,
        regrindableScrapKg: 0,
        nonReusableWasteKg: 0,
        gradeCScrapKg: 0,
        wastageReasons: new Set<string>(),
        qcInspections: 0,
        qcPassed: 0,
        qcConditional: 0,
        qcRejected: 0,
        grinderRegrindKg: 0,
        grinderDustKg: 0,
        weighedMachines: new Set<MachineLetter>()
      };

      // Pre-compute BOM decided plan for PO items
      if (po && Array.isArray(po.items)) {
        for (const item of po.items) {
          const itemKg = getItemWeightKg(item);
          bucket.targetOutputKg += itemKg;
          if (itemKg <= 0) continue;

          const matchedBom =
            boms.find(b => item.bomId && b.id === item.bomId) ||
            boms.find(
              b =>
                b.productionOrderNo &&
                (b.productionOrderNo.toUpperCase() === (po.orderNumber || '').toUpperCase() ||
                  b.productionOrderNo === po.id) &&
                (!b.orderItemSrNo || !item.srNo || b.orderItemSrNo === item.srNo)
            ) ||
            boms.find(
              b =>
                b.finishedGoodSku &&
                item.sizeLength &&
                item.sizeLength.toUpperCase().includes(b.finishedGoodSku.toUpperCase())
            );

          if (matchedBom && matchedBom.items.length > 0 && matchedBom.batchQuantity > 0) {
            bucket.bomMatchedCount += 1;
            bucket.bomNumbers.add(matchedBom.bomNumber);
            const bomUom = String(matchedBom.uom || 'KG').trim().toUpperCase();
            const isExplicitCountUom = ['ROLL', 'ROLLS', 'PCS', 'NOS', 'UNIT', 'UNITS', 'CUT', 'CUT LENGTH'].some(u =>
              bomUom.includes(u)
            );
            const itemCount = Number(item.noOfArticles) || Number(item.quantity) || 1;
            const totalBomPolymerKg = matchedBom.items.reduce((sum, mat) => {
              const gCode = classifyMaterialGrade(mat.itemName, mat.itemCode, undefined);
              return ['F', 'V', 'G', 'M', 'E'].includes(gCode) ? sum + (Number(mat.quantity) || 0) : sum;
            }, 0);
            // If BOM batchQuantity matches roll count while polymer KG >> batchQuantity, batchQuantity is actually roll count
            const isCountBasedBatch =
              isExplicitCountUom ||
              (itemCount > 0 &&
                Math.abs(matchedBom.batchQuantity - itemCount) < 0.01 &&
                totalBomPolymerKg > matchedBom.batchQuantity * 2);
            const scale = isCountBasedBatch
              ? itemCount / matchedBom.batchQuantity
              : itemKg / matchedBom.batchQuantity;

            for (const mat of matchedBom.items) {
              const gCode = classifyMaterialGrade(mat.itemName, mat.itemCode, undefined);
              if (gCode === 'PKG') continue; // Exclude packaging (paper core / bag / patta) from polymer KG balance
              if (!['F', 'V', 'G', 'M', 'E'].includes(gCode)) continue;
              const typedGrade = gCode as 'F' | 'V' | 'G' | 'M' | 'E';
              const scaledKg = (Number(mat.quantity) || 0) * scale;
              const scrapAllow = scaledKg * ((Number(mat.scrapPercentage) || 0) / 100);
              bucket.plannedByGrade[typedGrade] += scaledKg;
              bucket.plannedTotalKg += scaledKg;
              bucket.plannedScrapAllowanceKg += scrapAllow;
            }
          } else {
            // Standard 50% F / 50% V / 0.5% M industry baseline when no BOM is created yet
            const half = itemKg * 0.5;
            const mb = itemKg * 0.005;
            bucket.plannedByGrade.F += half;
            bucket.plannedByGrade.V += half;
            bucket.plannedByGrade.M += mb;
            bucket.plannedTotalKg += half + half + mb;
          }
        }
      }

      orderBuckets.set(upper, bucket);
      return bucket;
    };

    // Seed POs created/updated in range or active
    for (const o of orders) {
      const refDate = o.orderSheetDate || o.updatedAt;
      if (period.isAllTime || !dateFilter || (refDate >= period.rangeStart! && refDate <= period.rangeEnd!)) {
        ensureOrderBucket(o.orderNumber || o.id);
      }
    }

    // 1. Process Feeding Logs (includes machine/order RM grades + logged regrindable/non-reusable wastage)
    const totalFedByGrade = emptyGrades();
    let totalFeedingKg = 0;
    let feedingRegrindScrapKg = 0;
    let feedingNonReusableKg = 0;

    for (const log of feedingLogs) {
      const mLetter = normalizeMachineLetter(log.machineLetter || log.machineNo);
      if (machineFilter && mLetter !== machineFilter) continue;

      const poKey = resolveCanonicalPoKey(log.productionOrderId, log.remarks);
      if (poFilter && poKey.toUpperCase() !== poFilter.toUpperCase()) continue;

      const logTotal = Number(log.totalFeedingKg) || 0;
      const regrindScrap = Number(log.regrindableScrapKg) || 0;
      const nonReusable = Number(log.nonReusableWasteKg) || 0;
      const reason = log.wastageReason ? String(log.wastageReason).trim() : '';

      totalFeedingKg += logTotal;
      feedingRegrindScrapKg += regrindScrap;
      feedingNonReusableKg += nonReusable;

      const ob = ensureOrderBucket(poKey);
      ob.fedKg += logTotal;
      ob.feedingLogCount += 1;
      ob.machinesUsed.add(mLetter);
      ob.regrindableScrapKg += regrindScrap;
      ob.nonReusableWasteKg += nonReusable;
      if (reason) ob.wastageReasons.add(reason);

      const mb = machineAccum[mLetter];
      mb.totalFedKg += logTotal;
      mb.feedingRunsCount += 1;
      mb.recordedRegrindableScrapKg += regrindScrap;
      mb.recordedNonReusableWasteKg += nonReusable;
      if (reason) {
        mb.wastageReasons.set(reason, (mb.wastageReasons.get(reason) || 0) + regrindScrap + nonReusable);
      }
      const mOrd = mb.ordersMap.get(poKey) || { orderNumber: poKey, fedKg: 0, outputKg: 0, recordedScrapKg: 0 };
      mOrd.fedKg += logTotal;
      mOrd.recordedScrapKg += regrindScrap + nonReusable;
      mb.ordersMap.set(poKey, mOrd);

      for (const it of log.items || []) {
        const gCode = (it.gradeCode || 'F').toUpperCase() as 'F' | 'V' | 'G' | 'M' | 'E';
        const wt = Number(it.totalWeightKg) || 0;
        if (totalFedByGrade[gCode] !== undefined) {
          totalFedByGrade[gCode] += wt;
          ob.fedByGrade[gCode] += wt;
          mb.fedByGrade[gCode] += wt;
        }
      }
    }

    // Fallback to DailyPlantLog materialConsumptions for dates that have NO RawMaterialFeedingLog (e.g. July 2026)
    const feedingDateSet = new Set(feedingLogs.map(l => l.date.toISOString().slice(0, 10)));
    let plantLogWastageKg = 0;
    let plantLogLumpsKg = 0;

    for (const pl of plantLogs) {
      const dateStr = pl.date.toISOString().slice(0, 10);
      if (pl.wastage) {
        plantLogWastageKg += Number(pl.wastage.totalWasteKg) || (Number(pl.wastage.burntWasteKg) + Number(pl.wastage.stockWasteKg) + Number(pl.wastage.plantWasteKg));
      }
      if (pl.ancillaries) {
        plantLogLumpsKg += Number(pl.ancillaries.lumpsGenKg) || 0;
      }

      if (!feedingDateSet.has(dateStr) && !machineFilter && !poFilter && Array.isArray(pl.materialConsumptions) && pl.materialConsumptions.length > 0) {
        let dayTotal = 0;
        const ob = ensureOrderBucket('UNASSIGNED');
        for (const mc of pl.materialConsumptions) {
          const gCode = String(mc.gradeCode || '').toUpperCase() as 'F' | 'V' | 'G' | 'M' | 'E';
          const wt = Number(mc.consumedKg) || 0;
          if (totalFedByGrade[gCode] !== undefined && wt > 0) {
            totalFedByGrade[gCode] += wt;
            ob.fedByGrade[gCode] += wt;
            dayTotal += wt;
          }
        }
        totalFeedingKg += dayTotal;
        ob.fedKg += dayTotal;
      }
    }

    // 2. Process WeighmentLedgerEntry (Good Rolls vs Grade C Scrap Rolls)
    let totalFinishedOutputKg = 0;
    let totalBilledKg = 0;
    let totalGiveawayKg = 0;
    let totalRollCount = 0;
    let totalGradeCScrapKg = 0;
    let unassignedRollsCount = 0;

    for (const w of weighments) {
      const mLetter = normalizeMachineLetter(w.machineNo, w.rollStickerCode);
      if (machineFilter && mLetter !== machineFilter) continue;

      const poKey = resolveCanonicalPoKey(w.productionOrderId, w.notes);
      if (poFilter && poKey.toUpperCase() !== poFilter.toUpperCase()) continue;

      if (poKey === 'UNASSIGNED') unassignedRollsCount += 1;

      const actualNet = Number(w.actualNetWeightKg) || 0;
      const billed = Number(w.billedWeightKg) || 0;
      const giveaway = Number(w.giveawayWeightKg) || (actualNet - billed);
      const isScrap = isScrapRollGrade(w.rollGrade);

      const ob = ensureOrderBucket(poKey);
      const mb = machineAccum[mLetter];
      ob.weighedMachines.add(mLetter);
      if (poKey !== 'UNASSIGNED') {
        mb.weighedPoSet.add(poKey.toUpperCase());
      }

      if (isScrap) {
        totalGradeCScrapKg += actualNet;
        ob.gradeCScrapKg += actualNet;
        mb.gradeCScrapKg += actualNet;
      } else {
        totalFinishedOutputKg += actualNet;
        totalBilledKg += billed;
        totalGiveawayKg += giveaway;
        totalRollCount += 1;

        ob.weighedGoodKg += actualNet;
        ob.billedKg += billed;
        ob.giveawayKg += giveaway;
        ob.rollCount += 1;

        mb.finishedOutputKg += actualNet;
        mb.billedKg += billed;
        mb.giveawayKg += giveaway;
        mb.rollCount += 1;
      }

      const mOrd = mb.ordersMap.get(poKey) || { orderNumber: poKey, fedKg: 0, outputKg: 0, recordedScrapKg: 0 };
      if (isScrap) mOrd.recordedScrapKg += actualNet;
      else mOrd.outputKg += actualNet;
      mb.ordersMap.set(poKey, mOrd);
    }

    // Include completed ProductionOrderItems that do NOT yet have physical weighment rolls on that machine
    for (const o of orders) {
      const poKey = o.orderNumber || o.id;
      if (poFilter && poKey.toUpperCase() !== poFilter.toUpperCase()) continue;

      for (const item of o.items || []) {
        const isDone = item.status === 'Completed' || item.isStockPosted || (Number(item.completionPercentage) || 0) >= 100;
        if (!isDone) continue;
        const itemDate = item.stockPostedAt || item.updatedAt;
        if (!period.isAllTime && dateFilter && (itemDate < period.rangeStart! || itemDate > period.rangeEnd!)) {
          continue;
        }
        const mLetter = normalizeMachineLetter(item.assignedMachine || o.assignedMachine);
        if (machineFilter && mLetter !== machineFilter) continue;

        const ob = ensureOrderBucket(poKey);
        if (ob.weighedMachines.has(mLetter)) continue; // Avoid double-counting weighed rolls

        const itemKg = getItemWeightKg(item);
        if (itemKg <= 0) continue;

        totalFinishedOutputKg += itemKg;
        ob.completedFallbackKg += itemKg;
        machineAccum[mLetter].finishedOutputKg += itemKg;

        const mbOrd = machineAccum[mLetter].ordersMap.get(poKey) || { orderNumber: poKey, fedKg: 0, outputKg: 0, recordedScrapKg: 0 };
        mbOrd.outputKg += itemKg;
        machineAccum[mLetter].ordersMap.set(poKey, mbOrd);
      }
    }

    // 3. Process 2-Hour Machine QC Reports
    let qcTotal = 0;
    let qcPassed = 0;
    let qcConditional = 0;
    let qcRejected = 0;

    for (const qc of qcReports) {
      const mLetter = normalizeMachineLetter(qc.machineLetter || qc.machineNo);
      if (machineFilter && mLetter !== machineFilter) continue;

      const poKey = resolveCanonicalPoKey(qc.productionOrderId, qc.remarks);
      if (poFilter && poKey.toUpperCase() !== poFilter.toUpperCase()) continue;

      qcTotal += 1;
      const st = String(qc.status || 'PASSED').toUpperCase();
      if (st === 'REJECTED') qcRejected += 1;
      else if (st === 'CONDITIONAL') qcConditional += 1;
      else qcPassed += 1;

      const mb = machineAccum[mLetter];
      mb.qcInspections += 1;
      if (st === 'REJECTED') mb.qcRejected += 1;
      else if (st === 'CONDITIONAL') mb.qcConditional += 1;
      else mb.qcPassed += 1;

      if (poKey !== 'UNASSIGNED') {
        const ob = ensureOrderBucket(poKey);
        ob.qcInspections += 1;
        if (st === 'REJECTED') ob.qcRejected += 1;
        else if (st === 'CONDITIONAL') ob.qcConditional += 1;
        else ob.qcPassed += 1;
      }
    }

    // 4. Process Grinder Production Logs
    let grinderProducedKg = 0;
    let grinderSentToPlantKg = 0;
    let grinderDustLossKg = 0;

    for (const g of grinderLogs) {
      if (g.isOffDay) continue;
      const poKey = resolveCanonicalPoKey(g.productionOrderId, g.remarks);
      if (poFilter && poKey.toUpperCase() !== poFilter.toUpperCase()) continue;

      const produced = Number(g.totalKg) || 0;
      const plantWt = Number(g.plantWeightKg) || 0;
      const dust = (Number(g.bhukiKg) || 0) + (Number(g.rooKg) || 0) + (Number(g.pavdarKg) || 0);

      grinderProducedKg += produced;
      grinderSentToPlantKg += plantWt;
      grinderDustLossKg += dust;

      if (poKey !== 'UNASSIGNED') {
        const ob = ensureOrderBucket(poKey);
        ob.grinderRegrindKg += produced;
        ob.grinderDustKg += dust;
      }
    }

    // Format Per-Order Report rows
    const perOrderReport = Array.from(orderBuckets.values())
      .filter(ob => ob.orderNumber !== 'UNASSIGNED' || ob.fedKg > 0 || ob.weighedGoodKg > 0 || ob.gradeCScrapKg > 0)
      .map(ob => {
        const finishedOutputKg = Number((ob.weighedGoodKg + ob.completedFallbackKg).toFixed(2));
        const recordedWastageKg = Number((ob.regrindableScrapKg + ob.nonReusableWasteKg + ob.gradeCScrapKg).toFixed(2));
        const impliedWastageKg = ob.fedKg > 0 ? Number(Math.max(0, ob.fedKg - finishedOutputKg).toFixed(2)) : 0;
        const unaccountedVarianceKg = ob.fedKg > 0 ? Number((ob.fedKg - (finishedOutputKg + recordedWastageKg)).toFixed(2)) : 0;
        const yieldPct = ob.fedKg > 0 ? Number(((finishedOutputKg / ob.fedKg) * 100).toFixed(1)) : 0;
        const wastagePct = ob.fedKg > 0 ? Number(((impliedWastageKg / ob.fedKg) * 100).toFixed(1)) : 0;
        const bomVarianceKg = ob.plannedTotalKg > 0 && ob.fedKg > 0 ? Number((ob.fedKg - ob.plannedTotalKg).toFixed(2)) : 0;
        const bomVariancePct = ob.plannedTotalKg > 0 && ob.fedKg > 0 ? Number(((bomVarianceKg / ob.plannedTotalKg) * 100).toFixed(1)) : 0;

        let verificationStatus = 'No Feeding Logged';
        if (ob.fedKg > 0) {
          if (wastagePct > 8 || ob.qcRejected > 0) verificationStatus = 'High Wastage Alert';
          else if (bomVariancePct > 5) verificationStatus = 'Over-Consumed vs BOM';
          else if (finishedOutputKg === 0) verificationStatus = 'In Progress / Unweighed';
          else verificationStatus = 'Verified';
        } else if (finishedOutputKg > 0) {
          verificationStatus = 'Missing Feeding Log';
        }

        return {
          orderNumber: ob.orderNumber,
          orderId: ob.orderId,
          customerName: ob.customerName,
          status: ob.status,
          orderDate: ob.orderDate,
          bomMatched: ob.bomMatchedCount > 0,
          bomSourceLabel:
            ob.bomMatchedCount > 0
              ? Array.from(ob.bomNumbers).join(', ')
              : 'Est. Baseline (50F / 50V / 0.5M)',
          targetOutputKg: Number(ob.targetOutputKg.toFixed(2)),
          plannedTotalKg: Number(ob.plannedTotalKg.toFixed(2)),
          plannedScrapAllowanceKg: Number(ob.plannedScrapAllowanceKg.toFixed(2)),
          plannedByGrade: roundGrades(ob.plannedByGrade),
          actualFedKg: Number(ob.fedKg.toFixed(2)),
          fedByGrade: roundGrades(ob.fedByGrade),
          feedingLogCount: ob.feedingLogCount,
          machinesUsed: Array.from(ob.machinesUsed).sort(),
          finishedOutputKg,
          weighedGoodKg: Number(ob.weighedGoodKg.toFixed(2)),
          completedFallbackKg: Number(ob.completedFallbackKg.toFixed(2)),
          billedKg: Number(ob.billedKg.toFixed(2)),
          giveawayKg: Number(ob.giveawayKg.toFixed(2)),
          rollCount: ob.rollCount,
          regrindableScrapKg: Number(ob.regrindableScrapKg.toFixed(2)),
          nonReusableWasteKg: Number(ob.nonReusableWasteKg.toFixed(2)),
          gradeCScrapKg: Number(ob.gradeCScrapKg.toFixed(2)),
          recordedWastageKg,
          impliedWastageKg,
          unaccountedVarianceKg,
          yieldPct,
          wastagePct,
          bomVarianceKg,
          bomVariancePct,
          gradeVariance: {
            F: Number((ob.fedByGrade.F - ob.plannedByGrade.F).toFixed(2)),
            V: Number((ob.fedByGrade.V - ob.plannedByGrade.V).toFixed(2)),
            G: Number((ob.fedByGrade.G - ob.plannedByGrade.G).toFixed(2)),
            M: Number((ob.fedByGrade.M - ob.plannedByGrade.M).toFixed(2)),
            E: Number((ob.fedByGrade.E - ob.plannedByGrade.E).toFixed(2))
          },
          qcSummary: {
            inspections: ob.qcInspections,
            passed: ob.qcPassed,
            conditional: ob.qcConditional,
            rejected: ob.qcRejected
          },
          grinderRegrindKg: Number(ob.grinderRegrindKg.toFixed(2)),
          grinderDustKg: Number(ob.grinderDustKg.toFixed(2)),
          wastageReasons: Array.from(ob.wastageReasons),
          verificationStatus
        };
      })
      .sort((a, b) => (b.actualFedKg + b.finishedOutputKg) - (a.actualFedKg + a.finishedOutputKg));

    // Format Per-Machine Report rows
    const perMachineReport = (['A', 'B', 'C', 'D'] as MachineLetter[]).map(letter => {
      const mb = machineAccum[letter];
      const recordedWastageKg = Number(
        (mb.recordedRegrindableScrapKg + mb.recordedNonReusableWasteKg + mb.gradeCScrapKg).toFixed(2)
      );
      const impliedWastageKg =
        mb.totalFedKg > 0 ? Number(Math.max(0, mb.totalFedKg - mb.finishedOutputKg).toFixed(2)) : 0;
      const unaccountedVarianceKg =
        mb.totalFedKg > 0 ? Number((mb.totalFedKg - (mb.finishedOutputKg + recordedWastageKg)).toFixed(2)) : 0;

      return {
        letter: mb.letter,
        code: mb.code,
        name: mb.name,
        totalFedKg: Number(mb.totalFedKg.toFixed(2)),
        fedByGrade: roundGrades(mb.fedByGrade),
        feedingRunsCount: mb.feedingRunsCount,
        finishedOutputKg: Number(mb.finishedOutputKg.toFixed(2)),
        billedKg: Number(mb.billedKg.toFixed(2)),
        giveawayKg: Number(mb.giveawayKg.toFixed(2)),
        rollCount: mb.rollCount,
        regrindableScrapKg: Number(mb.recordedRegrindableScrapKg.toFixed(2)),
        nonReusableWasteKg: Number(mb.recordedNonReusableWasteKg.toFixed(2)),
        gradeCScrapKg: Number(mb.gradeCScrapKg.toFixed(2)),
        recordedWastageKg,
        impliedWastageKg,
        unaccountedVarianceKg,
        yieldPct: mb.totalFedKg > 0 ? Number(((mb.finishedOutputKg / mb.totalFedKg) * 100).toFixed(1)) : 0,
        wastagePct: mb.totalFedKg > 0 ? Number(((impliedWastageKg / mb.totalFedKg) * 100).toFixed(1)) : 0,
        qcSummary: {
          inspections: mb.qcInspections,
          passed: mb.qcPassed,
          conditional: mb.qcConditional,
          rejected: mb.qcRejected,
          passRatePct: mb.qcInspections > 0 ? Number(((mb.qcPassed / mb.qcInspections) * 100).toFixed(1)) : 100
        },
        wastageReasons: Array.from(mb.wastageReasons.entries()).map(([reason, kg]) => ({
          reason,
          kg: Number(kg.toFixed(2))
        })),
        ordersHandled: Array.from(mb.ordersMap.values()).map(o => ({
          orderNumber: o.orderNumber,
          fedKg: Number(o.fedKg.toFixed(2)),
          outputKg: Number(o.outputKg.toFixed(2)),
          wastageKg: o.fedKg > 0 ? Number(Math.max(0, o.fedKg - o.outputKg).toFixed(2)) : 0,
          recordedScrapKg: Number(o.recordedScrapKg.toFixed(2))
        }))
      };
    });

    // Overall Closed-Loop Mass Balance
    const totalRecordedRegrindableScrapKg = Number((feedingRegrindScrapKg + totalGradeCScrapKg).toFixed(2));
    const totalRecordedNonReusableWasteKg = Number((feedingNonReusableKg + plantLogWastageKg + plantLogLumpsKg).toFixed(2));
    const totalRecordedWastageKg = Number((totalRecordedRegrindableScrapKg + totalRecordedNonReusableWasteKg).toFixed(2));
    const totalImpliedWastageKg =
      totalFeedingKg > 0 ? Number(Math.max(0, totalFeedingKg - totalFinishedOutputKg).toFixed(2)) : 0;
    const totalUnaccountedVarianceKg =
      totalFeedingKg > 0 ? Number((totalFeedingKg - (totalFinishedOutputKg + totalRecordedWastageKg)).toFixed(2)) : 0;

    const reusedGrinderKg = Number(totalFedByGrade.G.toFixed(2));
    const externalNewMaterialKg = Number(
      (totalFedByGrade.F + totalFedByGrade.V + totalFedByGrade.M + totalFedByGrade.E).toFixed(2)
    );
    const grinderInputTotalEstimate = grinderProducedKg + grinderDustLossKg;
    const grinderRecoveryPct =
      grinderInputTotalEstimate > 0 ? Number(((grinderProducedKg / grinderInputTotalEstimate) * 100).toFixed(1)) : 0;

    return res.json({
      success: true,
      periodLabel: period.periodLabel,
      isAllTime: period.isAllTime,
      closedLoopSummary: {
        totalFedKg: Number(totalFeedingKg.toFixed(2)),
        fedByGrade: roundGrades(totalFedByGrade),
        externalNewMaterialKg,
        reusedGrinderKg,
        finishedOutputKg: Number(totalFinishedOutputKg.toFixed(2)),
        billedOutputKg: Number(totalBilledKg.toFixed(2)),
        giveawayKg: Number(totalGiveawayKg.toFixed(2)),
        rollCount: totalRollCount,
        recordedRegrindableScrapKg: totalRecordedRegrindableScrapKg,
        recordedNonReusableWasteKg: totalRecordedNonReusableWasteKg,
        totalRecordedWastageKg,
        impliedWastageKg: totalImpliedWastageKg,
        unaccountedVarianceKg: totalUnaccountedVarianceKg,
        yieldPct: totalFeedingKg > 0 ? Number(((totalFinishedOutputKg / totalFeedingKg) * 100).toFixed(1)) : 0,
        wastagePct: totalFeedingKg > 0 ? Number(((totalImpliedWastageKg / totalFeedingKg) * 100).toFixed(1)) : 0,
        grinderProducedKg: Number(grinderProducedKg.toFixed(2)),
        grinderSentToPlantKg: Number(grinderSentToPlantKg.toFixed(2)),
        grinderDustLossKg: Number(grinderDustLossKg.toFixed(2)),
        grinderReusedInFeedingKg: reusedGrinderKg,
        grinderReuseGapKg: Number((grinderSentToPlantKg - reusedGrinderKg).toFixed(2)),
        grinderRecoveryPct,
        qcInspections: qcTotal,
        qcPassed,
        qcConditional,
        qcRejected,
        qcPassRatePct: qcTotal > 0 ? Number(((qcPassed / qcTotal) * 100).toFixed(1)) : 100,
        unassignedRollsCount,
        dbBomCount: boms.length
      },
      perOrderReport,
      perMachineReport
    });
  } catch (error: any) {
    console.error('Error computing production reconciliation:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
