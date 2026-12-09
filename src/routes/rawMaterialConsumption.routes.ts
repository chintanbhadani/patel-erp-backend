import { Router, Request, Response } from 'express';
import { PrismaClient, Shift } from '@prisma/client';

const router = Router();
const prisma = new PrismaClient();

// Machine letter normalizer with colors
function normalizeMachine(machineStr?: string | null): { letter: 'A' | 'B' | 'C' | 'D'; code: string; name: string; color: string } {
  const m = String(machineStr || '').trim().toUpperCase();
  if (m === 'A' || m === 'EXT-01' || m === 'M-01' || m.includes('MACHINE A') || m.includes('MACHINE 1') || m.includes('LINE A') || m.includes('A -') || m.startsWith('A')) {
    return { letter: 'A', code: 'EXT-01', name: 'Machine A (EXT-01)', color: '#10b981' }; // Emerald
  }
  if (m === 'B' || m === 'EXT-02' || m === 'M-02' || m.includes('MACHINE B') || m.includes('MACHINE 2') || m.includes('LINE B') || m.includes('B -') || m.startsWith('B')) {
    return { letter: 'B', code: 'EXT-02', name: 'Machine B (EXT-02)', color: '#0ea5e9' }; // Sky Blue
  }
  if (m === 'C' || m === 'EXT-03' || m === 'M-03' || m.includes('MACHINE C') || m.includes('MACHINE 3') || m.includes('LINE C') || m.includes('C -') || m.startsWith('C')) {
    return { letter: 'C', code: 'EXT-03', name: 'Machine C (EXT-03)', color: '#6366f1' }; // Indigo
  }
  if (m === 'D' || m === 'EXT-04' || m === 'M-04' || m.includes('MACHINE D') || m.includes('MACHINE 4') || m.includes('LINE D') || m.includes('D -') || m.startsWith('D')) {
    return { letter: 'D', code: 'EXT-04', name: 'Machine D (EXT-04)', color: '#a855f7' }; // Purple
  }
  return { letter: 'A', code: 'EXT-01', name: 'Machine A (EXT-01)', color: '#10b981' };
}

// Helper to parse date boundaries
function parseDateRange(reqQuery: any): { rangeStart: Date; rangeEnd: Date; periodLabel: string; monthStr: string } {
  const { month, startDate, endDate } = reqQuery;

  if (startDate && endDate && typeof startDate === 'string' && typeof endDate === 'string') {
    const [sY, sM, sD] = startDate.split('-').map(Number);
    const [eY, eM, eD] = endDate.split('-').map(Number);
    const rangeStart = new Date(Date.UTC(sY, sM - 1, sD, 0, 0, 0, 0));
    const rangeEnd = new Date(Date.UTC(eY, eM - 1, eD, 23, 59, 59, 999));
    return {
      rangeStart,
      rangeEnd,
      periodLabel: `${startDate} to ${endDate}`,
      monthStr: `${sY}-${String(sM).padStart(2, '0')}`
    };
  }

  if (month && typeof month === 'string') {
    const [yearNum, monthNum] = month.split('-').map(Number);
    const daysInMonth = new Date(yearNum, monthNum, 0).getDate();
    const rangeStart = new Date(Date.UTC(yearNum, monthNum - 1, 1, 0, 0, 0, 0));
    const rangeEnd = new Date(Date.UTC(yearNum, monthNum - 1, daysInMonth, 23, 59, 59, 999));
    return {
      rangeStart,
      rangeEnd,
      periodLabel: month,
      monthStr: month
    };
  }

  // Default to current month
  const now = new Date();
  const yearNum = now.getFullYear();
  const monthNum = now.getMonth() + 1;
  const monthStr = `${yearNum}-${String(monthNum).padStart(2, '0')}`;
  const daysInMonth = new Date(yearNum, monthNum, 0).getDate();
  const rangeStart = new Date(Date.UTC(yearNum, monthNum - 1, 1, 0, 0, 0, 0));
  const rangeEnd = new Date(Date.UTC(yearNum, monthNum - 1, daysInMonth, 23, 59, 59, 999));
  return {
    rangeStart,
    rangeEnd,
    periodLabel: monthStr,
    monthStr
  };
}

/**
 * GET /api/raw-material-consumption/analytics
 * Returns daily raw material consumption with stacked machine breakdown per day
 * for the requested date range.
 */
router.get('/analytics', async (req: Request, res: Response) => {
  try {
    const { rangeStart, rangeEnd, periodLabel, monthStr } = parseDateRange(req.query);

    // 1. Fetch all detailed feeding logs in range
    const feedingLogs = await prisma.rawMaterialFeedingLog.findMany({
      where: {
        date: {
          gte: rangeStart,
          lte: rangeEnd
        }
      },
      include: {
        items: true
      },
      orderBy: { date: 'asc' }
    });

    // 2. Fetch daily plant logs (for fallback/aggregation)
    const plantLogs = await prisma.dailyPlantLog.findMany({
      where: {
        date: {
          gte: rangeStart,
          lte: rangeEnd
        }
      },
      include: {
        materialConsumptions: true
      }
    });

    // 3. Fetch weighments AND completed Production Order items to compute production output KG per day & machine
    const [weighments, completedOrderItems] = await Promise.all([
      prisma.weighmentLedgerEntry.findMany({
        where: {
          createdAt: {
            gte: rangeStart,
            lte: rangeEnd
          }
        },
        select: {
          machineNo: true,
          rollStickerCode: true,
          productionOrderId: true,
          actualNetWeightKg: true,
          createdAt: true
        }
      }),
      prisma.productionOrderItem.findMany({
        where: {
          OR: [
            { status: 'Completed' },
            { isStockPosted: true },
            { completionPercentage: { gte: 100 } }
          ]
        },
        select: {
          assignedMachine: true,
          quantity: true,
          netWtArticles: true,
          totalWt: true,
          actualProducedQty: true,
          stockPostedAt: true,
          updatedAt: true,
          productionOrder: {
            select: {
              id: true,
              orderNumber: true,
              assignedMachine: true
            }
          }
        }
      })
    ]);

    // Index feeding logs by YYYY-MM-DD
    const feedingByDate = new Map<string, typeof feedingLogs>();
    feedingLogs.forEach(log => {
      const d = new Date(log.date);
      const dateStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      const list = feedingByDate.get(dateStr) || [];
      list.push(log);
      feedingByDate.set(dateStr, list);
    });

    // Index plant logs by YYYY-MM-DD
    const plantLogByDate = new Map<string, any>();
    plantLogs.forEach(log => {
      const d = new Date(log.date);
      const dateStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      plantLogByDate.set(dateStr, log);
    });

    // Track which Production Orders already have physical weighment entries (avoid double counting)
    const weighedPoKeys = new Set<string>();
    const weighmentsRatioByDate = new Map<string, Record<'A' | 'B' | 'C' | 'D', number>>();
    weighments.forEach(w => {
      const d = new Date(w.createdAt);
      const dateStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      const machine = normalizeMachine(w.machineNo || w.rollStickerCode?.[0]);
      const wt = Number(w.actualNetWeightKg) || 0;
      const rec = weighmentsRatioByDate.get(dateStr) || { A: 0, B: 0, C: 0, D: 0 };
      rec[machine.letter] += wt;
      weighmentsRatioByDate.set(dateStr, rec);

      if (w.productionOrderId && String(w.productionOrderId).trim()) {
        weighedPoKeys.add(`${String(w.productionOrderId).trim().toUpperCase()}__${machine.letter}`);
      }
    });

    // Add completed Production Order items whose completion/stock date falls within rangeStart..rangeEnd
    completedOrderItems.forEach(item => {
      const rawDate = item.stockPostedAt || item.updatedAt;
      if (!rawDate) return;
      const d = new Date(rawDate);
      if (d < rangeStart || d > rangeEnd) return;

      const dateStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      const machine = normalizeMachine(item.assignedMachine || item.productionOrder?.assignedMachine);

      const orderNoKey = item.productionOrder?.orderNumber
        ? `${item.productionOrder.orderNumber.toUpperCase()}__${machine.letter}`
        : '';
      const orderIdKey = item.productionOrder?.id
        ? `${item.productionOrder.id.toUpperCase()}__${machine.letter}`
        : '';
      if ((orderNoKey && weighedPoKeys.has(orderNoKey)) || (orderIdKey && weighedPoKeys.has(orderIdKey))) {
        return;
      }

      const itemWeightKg =
        Number(item.totalWt) ||
        (Number(item.netWtArticles) > 0 && Number(item.quantity) > 0
          ? Number(item.netWtArticles) * Number(item.quantity)
          : Number(item.actualProducedQty) || Number(item.quantity) || 0);

      if (itemWeightKg > 0) {
        const rec = weighmentsRatioByDate.get(dateStr) || { A: 0, B: 0, C: 0, D: 0 };
        rec[machine.letter] += itemWeightKg;
        weighmentsRatioByDate.set(dateStr, rec);
      }
    });

    // 4. Build Day-by-Day Timeline
    const days: any[] = [];
    const overallMachines = {
      A: { totalKg: 0, productionKg: 0, wastageKg: 0, color: '#10b981', name: 'Machine A (EXT-01)' },
      B: { totalKg: 0, productionKg: 0, wastageKg: 0, color: '#0ea5e9', name: 'Machine B (EXT-02)' },
      C: { totalKg: 0, productionKg: 0, wastageKg: 0, color: '#6366f1', name: 'Machine C (EXT-03)' },
      D: { totalKg: 0, productionKg: 0, wastageKg: 0, color: '#a855f7', name: 'Machine D (EXT-04)' }
    };
    const overallGrades: Record<string, number> = {
      F: 0,
      V: 0,
      G: 0,
      M: 0,
      E: 0
    };

    let totalPeriodConsumedKg = 0;
    let totalPeriodProductionKg = 0;
    let totalPeriodWastageKg = 0;
    let activeDaysCount = 0;

    const curr = new Date(rangeStart.getTime());
    let dayIndex = 1;

    while (curr <= rangeEnd) {
      const y = curr.getUTCFullYear();
      const m = String(curr.getUTCMonth() + 1).padStart(2, '0');
      const d = String(curr.getUTCDate()).padStart(2, '0');
      const dateStr = `${y}-${m}-${d}`;

      const dayFeedings = feedingByDate.get(dateStr) || [];
      const plantLog = plantLogByDate.get(dateStr);
      const dayWeighRatio = weighmentsRatioByDate.get(dateStr) || { A: 0, B: 0, C: 0, D: 0 };

      const dayMachines = {
        A: { kg: 0, color: '#10b981', name: 'Machine A (EXT-01)' },
        B: { kg: 0, color: '#0ea5e9', name: 'Machine B (EXT-02)' },
        C: { kg: 0, color: '#6366f1', name: 'Machine C (EXT-03)' },
        D: { kg: 0, color: '#a855f7', name: 'Machine D (EXT-04)' }
      };

      const dayGrades: Record<string, number> = {
        F: 0,
        V: 0,
        G: 0,
        M: 0,
        E: 0
      };

      if (dayFeedings.length > 0) {
        // Compute from explicit feeding logs
        dayFeedings.forEach(log => {
          const mLetter = (log.machineLetter || 'A').toUpperCase() as 'A' | 'B' | 'C' | 'D';
          const validLetter: 'A' | 'B' | 'C' | 'D' = ['A', 'B', 'C', 'D'].includes(mLetter) ? mLetter : 'A';
          let logKg = Number(log.totalFeedingKg) || 0;

          log.items.forEach(item => {
            const itemWt = Number(item.totalWeightKg) || 0;
            const code = (item.gradeCode || 'F').toUpperCase();
            if (dayGrades[code] !== undefined) {
              dayGrades[code] += itemWt;
              overallGrades[code] += itemWt;
            }
          });

          dayMachines[validLetter].kg += logKg;
        });
      } else if (plantLog && plantLog.materialConsumptions && plantLog.materialConsumptions.length > 0) {
        // Apportion plantLog consumption across active machines
        let plantLogTotal = 0;
        plantLog.materialConsumptions.forEach((mc: any) => {
          const code = String(mc.gradeCode || '').toUpperCase();
          const kg = Number(mc.consumedKg) || 0;
          if (dayGrades[code] !== undefined) {
            dayGrades[code] += kg;
            overallGrades[code] += kg;
          }
          plantLogTotal += kg;
        });

        const totalDayOut = dayWeighRatio.A + dayWeighRatio.B + dayWeighRatio.C + dayWeighRatio.D;
        if (totalDayOut > 0) {
          dayMachines.A.kg = Number(((dayWeighRatio.A / totalDayOut) * plantLogTotal).toFixed(1));
          dayMachines.B.kg = Number(((dayWeighRatio.B / totalDayOut) * plantLogTotal).toFixed(1));
          dayMachines.C.kg = Number(((dayWeighRatio.C / totalDayOut) * plantLogTotal).toFixed(1));
          dayMachines.D.kg = Number(((dayWeighRatio.D / totalDayOut) * plantLogTotal).toFixed(1));
        } else {
          // Equal split across 4 machines
          const quarter = Number((plantLogTotal / 4).toFixed(1));
          dayMachines.A.kg = quarter;
          dayMachines.B.kg = quarter;
          dayMachines.C.kg = quarter;
          dayMachines.D.kg = quarter;
        }
      }

      const dayTotalKg = Number((dayMachines.A.kg + dayMachines.B.kg + dayMachines.C.kg + dayMachines.D.kg).toFixed(1));
      if (dayTotalKg > 0) activeDaysCount++;

      totalPeriodConsumedKg += dayTotalKg;

      const buildMachineDayMetrics = (mKey: 'A' | 'B' | 'C' | 'D') => {
        const feedingKg = Number(dayMachines[mKey].kg.toFixed(1));
        const productionKg = Number((dayWeighRatio[mKey] || 0).toFixed(1));
        const wastageKg = feedingKg > 0 ? Number(Math.max(0, feedingKg - productionKg).toFixed(1)) : 0;
        const wastagePct = feedingKg > 0 ? Number(((wastageKg / feedingKg) * 100).toFixed(1)) : 0;
        const pct = dayTotalKg > 0 ? Number(((feedingKg / dayTotalKg) * 100).toFixed(1)) : 0;

        overallMachines[mKey].totalKg += feedingKg;
        overallMachines[mKey].productionKg += productionKg;
        overallMachines[mKey].wastageKg += wastageKg;

        return {
          kg: feedingKg,
          feedingKg,
          productionKg,
          wastageKg,
          wastagePct,
          pct,
          color: dayMachines[mKey].color,
          name: dayMachines[mKey].name
        };
      };

      const machineMetrics = {
        A: buildMachineDayMetrics('A'),
        B: buildMachineDayMetrics('B'),
        C: buildMachineDayMetrics('C'),
        D: buildMachineDayMetrics('D')
      };

      const dayTotalProductionKg = Number(
        (
          machineMetrics.A.productionKg +
          machineMetrics.B.productionKg +
          machineMetrics.C.productionKg +
          machineMetrics.D.productionKg
        ).toFixed(1)
      );
      const dayTotalWastageKg = Number(
        (
          machineMetrics.A.wastageKg +
          machineMetrics.B.wastageKg +
          machineMetrics.C.wastageKg +
          machineMetrics.D.wastageKg
        ).toFixed(1)
      );
      const dayWastagePct = dayTotalKg > 0 ? Number(((dayTotalWastageKg / dayTotalKg) * 100).toFixed(1)) : 0;

      totalPeriodProductionKg += dayTotalProductionKg;
      totalPeriodWastageKg += dayTotalWastageKg;

      days.push({
        day: dayIndex++,
        date: dateStr,
        totalKg: dayTotalKg,
        totalFeedingKg: dayTotalKg,
        totalProductionKg: dayTotalProductionKg,
        totalWastageKg: dayTotalWastageKg,
        wastagePct: dayWastagePct,
        machines: machineMetrics,
        grades: {
          F: Number(dayGrades.F.toFixed(1)),
          V: Number(dayGrades.V.toFixed(1)),
          G: Number(dayGrades.G.toFixed(1)),
          M: Number(dayGrades.M.toFixed(1)),
          E: Number(dayGrades.E.toFixed(1))
        }
      });

      curr.setUTCDate(curr.getUTCDate() + 1);
    }

    const effectiveDays = Math.max(1, activeDaysCount);
    const dailyAverageKg = Math.round(totalPeriodConsumedKg / effectiveDays);

    const buildMachineSummary = (mKey: 'A' | 'B' | 'C' | 'D') => {
      const m = overallMachines[mKey];
      const feedingKg = Number(m.totalKg.toFixed(1));
      const productionKg = Number(m.productionKg.toFixed(1));
      // Period-level mass balance (avoids multi-day false 100% wastage when feeding & weighing fall on different dates)
      const wastageKg = feedingKg > 0 ? Number(Math.max(0, feedingKg - productionKg).toFixed(1)) : 0;
      return {
        totalKg: feedingKg,
        feedingKg,
        productionKg,
        wastageKg,
        wastagePct: feedingKg > 0 ? Number(((wastageKg / feedingKg) * 100).toFixed(1)) : 0,
        pct: totalPeriodConsumedKg > 0 ? Number(((m.totalKg / totalPeriodConsumedKg) * 100).toFixed(1)) : 0,
        avgPerDay: Math.round(m.totalKg / effectiveDays),
        color: m.color,
        name: m.name
      };
    };

    // Compute machine percentages
    const machineShares = {
      A: buildMachineSummary('A'),
      B: buildMachineSummary('B'),
      C: buildMachineSummary('C'),
      D: buildMachineSummary('D')
    };

    const resolvedPeriodWastageKg =
      totalPeriodConsumedKg > 0
        ? Number(Math.max(0, totalPeriodConsumedKg - totalPeriodProductionKg).toFixed(1))
        : 0;

    // Compute grade totals and percentages
    const gradeShares = {
      F: { name: 'Flakes (F)', desc: '100% Recycled PET Bottle Flakes', totalKg: Number(overallGrades.F.toFixed(1)), pct: totalPeriodConsumedKg > 0 ? Number(((overallGrades.F / totalPeriodConsumedKg) * 100).toFixed(1)) : 0, color: '#10b981' },
      V: { name: 'Virgin (V)', desc: 'Virgin PET Chips / Granules', totalKg: Number(overallGrades.V.toFixed(1)), pct: totalPeriodConsumedKg > 0 ? Number(((overallGrades.V / totalPeriodConsumedKg) * 100).toFixed(1)) : 0, color: '#8b5cf6' },
      G: { name: 'Grinder (G)', desc: 'In-house Reground Polymer', totalKg: Number(overallGrades.G.toFixed(1)), pct: totalPeriodConsumedKg > 0 ? Number(((overallGrades.G / totalPeriodConsumedKg) * 100).toFixed(1)) : 0, color: '#f59e0b' },
      M: { name: 'Masterbatch (M)', desc: 'Color Pigment & UV Additive', totalKg: Number(overallGrades.M.toFixed(1)), pct: totalPeriodConsumedKg > 0 ? Number(((overallGrades.M / totalPeriodConsumedKg) * 100).toFixed(1)) : 0, color: '#06b6d4' },
      E: { name: 'Endera (E)', desc: 'Extrusion Modifier & Processing Aid', totalKg: Number(overallGrades.E.toFixed(1)), pct: totalPeriodConsumedKg > 0 ? Number(((overallGrades.E / totalPeriodConsumedKg) * 100).toFixed(1)) : 0, color: '#ec4899' }
    };

    res.json({
      periodLabel,
      month: monthStr,
      startDate: rangeStart.toISOString().slice(0, 10),
      endDate: rangeEnd.toISOString().slice(0, 10),
      daysCount: days.length,
      activeDaysCount,
      summary: {
        totalConsumedKg: Number(totalPeriodConsumedKg.toFixed(1)),
        totalProductionKg: Number(totalPeriodProductionKg.toFixed(1)),
        totalWastageKg: resolvedPeriodWastageKg,
        wastagePct: totalPeriodConsumedKg > 0 ? Number(((resolvedPeriodWastageKg / totalPeriodConsumedKg) * 100).toFixed(1)) : 0,
        dailyAverageKg,
        machineShares,
        gradeShares
      },
      days
    });
  } catch (error: any) {
    console.error('Error generating raw material consumption analytics:', error);
    res.status(500).json({ error: error.message || 'Failed to generate raw material analytics' });
  }
});

/**
 * GET /api/raw-material-consumption/feeding-logs
 * List feeding report records with items
 */
router.get('/feeding-logs', async (req: Request, res: Response) => {
  try {
    const { startDate, endDate, machineLetter, shift } = req.query;

    const where: any = {};
    if (startDate && endDate) {
      const [sY, sM, sD] = String(startDate).split('-').map(Number);
      const [eY, eM, eD] = String(endDate).split('-').map(Number);
      where.date = {
        gte: new Date(Date.UTC(sY, sM - 1, sD, 0, 0, 0, 0)),
        lte: new Date(Date.UTC(eY, eM - 1, eD, 23, 59, 59, 999))
      };
    }

    if (machineLetter && typeof machineLetter === 'string' && machineLetter !== 'ALL') {
      where.machineLetter = machineLetter.toUpperCase();
    }

    if (shift && typeof shift === 'string' && shift !== 'ALL') {
      where.shift = shift as Shift;
    }

    const logs = await prisma.rawMaterialFeedingLog.findMany({
      where,
      include: {
        items: true
      },
      orderBy: [
        { date: 'desc' },
        { createdAt: 'desc' }
      ]
    });

    res.json({ logs });
  } catch (error: any) {
    console.error('Error fetching raw material feeding logs:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch feeding logs' });
  }
});

function parseFeedingLogDate(rawDate: string): Date {
  const s = String(rawDate || '').trim();
  const dotOrSlash = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  if (dotOrSlash) {
    const [, d, m, y] = dotOrSlash;
    return new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), 0, 0, 0, 0));
  }
  const iso = s.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})/);
  if (iso) {
    const [, y, m, d] = iso;
    return new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), 0, 0, 0, 0));
  }
  const parsed = new Date(s);
  if (!isNaN(parsed.getTime())) {
    return new Date(Date.UTC(parsed.getFullYear(), parsed.getMonth(), parsed.getDate(), 0, 0, 0, 0));
  }
  throw new Error(`Invalid date value: "${rawDate}"`);
}

function buildFeedingLogData(payload: any) {
  const {
    date,
    shift,
    machineNo,
    productionOrderId,
    productName,
    batchNo,
    strapSize,
    supervisorName,
    remarks,
    regrindableScrapKg,
    nonReusableWasteKg,
    wastageReason,
    items
  } = payload || {};

  if (!date) {
    throw new Error('Date is required');
  }

  const machineInfo = normalizeMachine(machineNo);
  const logDate = parseFeedingLogDate(String(date));
  const remarksPoMatch = String(remarks || '').match(/\b(?:PO|PSPL\/PO)[\/\-][A-Z0-9\-\/]+\b/i);
  const resolvedPo = productionOrderId
    ? String(productionOrderId).trim()
    : remarksPoMatch
    ? remarksPoMatch[0].toUpperCase()
    : null;

  const feedingItems = (items || []).map((item: any) => {
    const bagCount = parseInt(item.bagCount, 10) || 0;
    const weightPerBag = Number(item.weightPerBagKg) || 35.0;
    const totalWeight = Number(item.totalWeightKg) || bagCount * weightPerBag;

    return {
      gradeCode: (item.gradeCode || 'F').toUpperCase(),
      materialName: item.materialName || 'PET Flakes',
      lotNo: item.lotNo || null,
      bagCount,
      weightPerBagKg: weightPerBag,
      totalWeightKg: Number(totalWeight.toFixed(2))
    };
  });

  const totalFeedingKg = Number(
    feedingItems.reduce((acc: number, item: any) => acc + item.totalWeightKg, 0).toFixed(2)
  );

  return {
    date: logDate,
    shift: String(shift || '').toUpperCase().startsWith('N') ? Shift.NIGHT : Shift.DAY,
    machineNo: machineInfo.code,
    machineLetter: machineInfo.letter,
    productionOrderId: resolvedPo && resolvedPo.toUpperCase() !== 'PLANT STOCK' ? resolvedPo : null,
    productName: productName || null,
    batchNo: batchNo || null,
    strapSize: strapSize || null,
    supervisorName: supervisorName || null,
    remarks: remarks || null,
    totalFeedingKg,
    regrindableScrapKg: regrindableScrapKg !== undefined && regrindableScrapKg !== '' ? Number(regrindableScrapKg) : 0,
    nonReusableWasteKg: nonReusableWasteKg !== undefined && nonReusableWasteKg !== '' ? Number(nonReusableWasteKg) : 0,
    wastageReason: wastageReason ? String(wastageReason).trim() : null,
    items: {
      create: feedingItems
    }
  };
}

/**
 * POST /api/raw-material-consumption/feeding-logs
 * Create new Raw Material Feeding Report (matching paper report)
 */
router.post('/feeding-logs', async (req: Request, res: Response) => {
  try {
    if (!req.body?.date) {
      return res.status(400).json({ error: 'Date is required' });
    }

    const data = buildFeedingLogData(req.body);
    const created = await prisma.rawMaterialFeedingLog.create({
      data,
      include: {
        items: true
      }
    });

    res.status(201).json({
      message: 'Raw material feeding log saved successfully',
      log: created
    });
  } catch (error: any) {
    console.error('Error saving raw material feeding log:', error);
    res.status(500).json({ error: error.message || 'Failed to save feeding log' });
  }
});

/**
 * POST /api/raw-material-consumption/feeding-logs/bulk
 * Bulk import multiple Raw Material Feeding Reports from Excel / CSV / Numbers
 */
router.post('/feeding-logs/bulk', async (req: Request, res: Response) => {
  try {
    const { logs } = req.body;
    if (!Array.isArray(logs) || logs.length === 0) {
      return res.status(400).json({ error: 'No feeding logs provided for bulk upload' });
    }

    const prepared = logs.map((entry: any) => buildFeedingLogData(entry));
    const createdLogs = await prisma.$transaction(
      prepared.map(data =>
        prisma.rawMaterialFeedingLog.create({
          data,
          include: { items: true }
        })
      )
    );

    res.status(201).json({
      message: `Successfully imported ${createdLogs.length} feeding report(s)`,
      count: createdLogs.length,
      logs: createdLogs
    });
  } catch (error: any) {
    console.error('Error bulk importing raw material feeding logs:', error);
    res.status(500).json({ error: error.message || 'Failed to bulk import feeding logs' });
  }
});

/**
 * DELETE /api/raw-material-consumption/feeding-logs/:id
 */
router.delete('/feeding-logs/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    await prisma.rawMaterialFeedingLog.delete({
      where: { id }
    });
    res.json({ message: 'Feeding log deleted successfully' });
  } catch (error: any) {
    console.error('Error deleting feeding log:', error);
    res.status(500).json({ error: error.message || 'Failed to delete feeding log' });
  }
});

export default router;
