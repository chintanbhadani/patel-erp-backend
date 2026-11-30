import { Router, Request, Response } from 'express';
import { PrismaClient, Shift } from '@prisma/client';

const router = Router();
const prisma = new PrismaClient();

// Machine letter normalizer
function normalizeMachine(machineStr?: string | null): { letter: 'A' | 'B' | 'C' | 'D'; code: string; name: string; color: string } {
  const m = String(machineStr || '').trim().toUpperCase();
  if (m === 'A' || m === 'EXT-01' || m.includes('MACHINE A') || m.includes('LINE A') || m.includes('A -') || m.startsWith('A')) {
    return { letter: 'A', code: 'EXT-01', name: 'Machine A (EXT-01)', color: '#10b981' };
  }
  if (m === 'B' || m === 'EXT-02' || m.includes('MACHINE B') || m.includes('LINE B') || m.includes('B -') || m.startsWith('B')) {
    return { letter: 'B', code: 'EXT-02', name: 'Machine B (EXT-02)', color: '#0ea5e9' };
  }
  if (m === 'C' || m === 'EXT-03' || m.includes('MACHINE C') || m.includes('LINE C') || m.includes('C -') || m.startsWith('C')) {
    return { letter: 'C', code: 'EXT-03', name: 'Machine C (EXT-03)', color: '#6366f1' };
  }
  if (m === 'D' || m === 'EXT-04' || m.includes('MACHINE D') || m.includes('LINE D') || m.includes('D -') || m.startsWith('D')) {
    return { letter: 'D', code: 'EXT-04', name: 'Machine D (EXT-04)', color: '#a855f7' };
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
 * GET /api/machine-qc/analytics
 * Statistical aggregates of QC measurement reports across date range
 */
router.get('/analytics', async (req: Request, res: Response) => {
  try {
    const { rangeStart, rangeEnd, periodLabel, monthStr } = parseDateRange(req.query);
    const { machineLetter } = req.query;

    const where: any = {
      date: {
        gte: rangeStart,
        lte: rangeEnd
      }
    };

    if (machineLetter && typeof machineLetter === 'string' && machineLetter !== 'ALL') {
      where.machineLetter = machineLetter.toUpperCase();
    }

    const reports = await prisma.machineQcReport.findMany({
      where,
      include: {
        readings: true
      },
      orderBy: [
        { date: 'desc' },
        { createdAt: 'desc' }
      ]
    });

    let totalReadingsCount = 0;
    let sumTensile = 0;
    let countTensile = 0;
    let sumGpm = 0;
    let countGpm = 0;
    let sumThickness = 0;
    let countThickness = 0;
    let sumWidth = 0;
    let countWidth = 0;
    let sumElongation = 0;
    let countElongation = 0;

    let passedReportsCount = 0;
    const machineStats: Record<'A' | 'B' | 'C' | 'D', {
      inspections: number;
      readings: number;
      passed: number;
      sumTensile: number;
      countTensile: number;
      sumGpm: number;
      countGpm: number;
    }> = {
      A: { inspections: 0, readings: 0, passed: 0, sumTensile: 0, countTensile: 0, sumGpm: 0, countGpm: 0 },
      B: { inspections: 0, readings: 0, passed: 0, sumTensile: 0, countTensile: 0, sumGpm: 0, countGpm: 0 },
      C: { inspections: 0, readings: 0, passed: 0, sumTensile: 0, countTensile: 0, sumGpm: 0, countGpm: 0 },
      D: { inspections: 0, readings: 0, passed: 0, sumTensile: 0, countTensile: 0, sumGpm: 0, countGpm: 0 }
    };

    reports.forEach(rep => {
      const mLetter = (rep.machineLetter || 'A') as 'A' | 'B' | 'C' | 'D';
      const validLetter = ['A', 'B', 'C', 'D'].includes(mLetter) ? mLetter : 'A';

      machineStats[validLetter].inspections++;
      if (rep.status === 'PASSED') {
        passedReportsCount++;
        machineStats[validLetter].passed++;
      }

      rep.readings.forEach(rd => {
        totalReadingsCount++;
        machineStats[validLetter].readings++;

        if (rd.tensileStrength !== null) {
          const t = Number(rd.tensileStrength);
          if (t > 0) {
            sumTensile += t;
            countTensile++;
            machineStats[validLetter].sumTensile += t;
            machineStats[validLetter].countTensile++;
          }
        }

        if (rd.gpm !== null) {
          const g = Number(rd.gpm);
          if (g > 0) {
            sumGpm += g;
            countGpm++;
            machineStats[validLetter].sumGpm += g;
            machineStats[validLetter].countGpm++;
          }
        }

        if (rd.thicknessMm !== null) {
          const th = Number(rd.thicknessMm);
          if (th > 0) {
            sumThickness += th;
            countThickness++;
          }
        }

        if (rd.widthMm !== null) {
          const w = Number(rd.widthMm);
          if (w > 0) {
            sumWidth += w;
            countWidth++;
          }
        }

        if (rd.elongationPct !== null) {
          const el = Number(rd.elongationPct);
          if (el > 0) {
            sumElongation += el;
            countElongation++;
          }
        }
      });
    });

    const totalReports = reports.length;
    const passRatePct = totalReports > 0 ? Number(((passedReportsCount / totalReports) * 100).toFixed(1)) : 100;
    const avgTensileStrength = countTensile > 0 ? Number((sumTensile / countTensile).toFixed(1)) : 0;
    const avgGpm = countGpm > 0 ? Number((sumGpm / countGpm).toFixed(2)) : 0;
    const avgThicknessMm = countThickness > 0 ? Number((sumThickness / countThickness).toFixed(2)) : 0;
    const avgWidthMm = countWidth > 0 ? Number((sumWidth / countWidth).toFixed(2)) : 0;
    const avgElongationPct = countElongation > 0 ? Number((sumElongation / countElongation).toFixed(1)) : 0;

    const machineBreakdown = {
      A: {
        name: 'Machine A (EXT-01)',
        color: '#10b981',
        inspections: machineStats.A.inspections,
        readings: machineStats.A.readings,
        passRatePct: machineStats.A.inspections > 0 ? Number(((machineStats.A.passed / machineStats.A.inspections) * 100).toFixed(1)) : 100,
        avgTensile: machineStats.A.countTensile > 0 ? Number((machineStats.A.sumTensile / machineStats.A.countTensile).toFixed(1)) : 0,
        avgGpm: machineStats.A.countGpm > 0 ? Number((machineStats.A.sumGpm / machineStats.A.countGpm).toFixed(2)) : 0
      },
      B: {
        name: 'Machine B (EXT-02)',
        color: '#0ea5e9',
        inspections: machineStats.B.inspections,
        readings: machineStats.B.readings,
        passRatePct: machineStats.B.inspections > 0 ? Number(((machineStats.B.passed / machineStats.B.inspections) * 100).toFixed(1)) : 100,
        avgTensile: machineStats.B.countTensile > 0 ? Number((machineStats.B.sumTensile / machineStats.B.countTensile).toFixed(1)) : 0,
        avgGpm: machineStats.B.countGpm > 0 ? Number((machineStats.B.sumGpm / machineStats.B.countGpm).toFixed(2)) : 0
      },
      C: {
        name: 'Machine C (EXT-03)',
        color: '#6366f1',
        inspections: machineStats.C.inspections,
        readings: machineStats.C.readings,
        passRatePct: machineStats.C.inspections > 0 ? Number(((machineStats.C.passed / machineStats.C.inspections) * 100).toFixed(1)) : 100,
        avgTensile: machineStats.C.countTensile > 0 ? Number((machineStats.C.sumTensile / machineStats.C.countTensile).toFixed(1)) : 0,
        avgGpm: machineStats.C.countGpm > 0 ? Number((machineStats.C.sumGpm / machineStats.C.countGpm).toFixed(2)) : 0
      },
      D: {
        name: 'Machine D (EXT-04)',
        color: '#a855f7',
        inspections: machineStats.D.inspections,
        readings: machineStats.D.readings,
        passRatePct: machineStats.D.inspections > 0 ? Number(((machineStats.D.passed / machineStats.D.inspections) * 100).toFixed(1)) : 100,
        avgTensile: machineStats.D.countTensile > 0 ? Number((machineStats.D.sumTensile / machineStats.D.countTensile).toFixed(1)) : 0,
        avgGpm: machineStats.D.countGpm > 0 ? Number((machineStats.D.sumGpm / machineStats.D.countGpm).toFixed(2)) : 0
      }
    };

    res.json({
      periodLabel,
      month: monthStr,
      startDate: rangeStart.toISOString().slice(0, 10),
      endDate: rangeEnd.toISOString().slice(0, 10),
      summary: {
        totalReports,
        totalReadingsCount,
        passRatePct,
        avgTensileStrength,
        avgGpm,
        avgThicknessMm,
        avgWidthMm,
        avgElongationPct
      },
      machineBreakdown,
      reportsCount: reports.length
    });
  } catch (error: any) {
    console.error('Error fetching machine QC analytics:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch QC analytics' });
  }
});

/**
 * GET /api/machine-qc/reports
 * List QC reports with filtered options
 */
router.get('/reports', async (req: Request, res: Response) => {
  try {
    const { startDate, endDate, machineLetter, shift, batchNo, search } = req.query;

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

    if (batchNo && typeof batchNo === 'string' && batchNo.trim()) {
      where.batchNo = { contains: batchNo.trim(), mode: 'insensitive' };
    }

    if (search && typeof search === 'string' && search.trim()) {
      const q = search.trim();
      where.OR = [
        { batchNo: { contains: q, mode: 'insensitive' } },
        { productName: { contains: q, mode: 'insensitive' } },
        { operatorName: { contains: q, mode: 'insensitive' } },
        { inspectorName: { contains: q, mode: 'insensitive' } },
        { remarks: { contains: q, mode: 'insensitive' } }
      ];
    }

    const reports = await prisma.machineQcReport.findMany({
      where,
      include: {
        readings: {
          orderBy: [
            { strapLine: 'asc' },
            { timeSlot: 'asc' }
          ]
        }
      },
      orderBy: [
        { date: 'desc' },
        { createdAt: 'desc' }
      ]
    });

    res.json({ reports });
  } catch (error: any) {
    console.error('Error fetching machine QC reports:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch QC reports' });
  }
});

/**
 * GET /api/machine-qc/reports/:id
 * Get single QC report details
 */
router.get('/reports/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const report = await prisma.machineQcReport.findUnique({
      where: { id },
      include: {
        readings: {
          orderBy: [
            { strapLine: 'asc' },
            { timeSlot: 'asc' }
          ]
        }
      }
    });

    if (!report) {
      return res.status(404).json({ error: 'QC report not found' });
    }

    res.json({ report });
  } catch (error: any) {
    console.error('Error fetching QC report details:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch QC report details' });
  }
});

/**
 * POST /api/machine-qc/reports
 * Create a new Quality Measurement Report with 2-hour readings
 */
router.post('/reports', async (req: Request, res: Response) => {
  try {
    const {
      date, // YYYY-MM-DD
      shift, // "DAY" | "NIGHT"
      machineNo, // "A" | "EXT-01" | "Machine A"
      productName, // "70% RECYCLED PLASTIC CONTENT PET STRAP"
      batchNo, // "A26IYD70"
      strapSize, // "19.00 X 1.00 mm"
      color, // "Green"
      operatorName, // "Hiramam"
      inspectorName, // "QC Inspector"
      weightKg,
      surfaceType, // "Plain" | "Embossed"
      status, // "PASSED" | "CONDITIONAL" | "REJECTED"
      remarks,
      readings // Array of { strapLine, timeSlot, thicknessMm, widthMm, gpm, splitTest, tensileStrength, peakLoad, elongationPct, remarks }
    } = req.body;

    if (!date) {
      return res.status(400).json({ error: 'Date is required' });
    }

    const machineInfo = normalizeMachine(machineNo);
    let reportDate: Date;
    if (typeof date === 'string' && date.includes('T')) {
      reportDate = new Date(date);
    } else if (typeof date === 'string' && date.includes('-')) {
      const parts = date.split('-');
      const y = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10);
      const d = parseInt(parts[2], 10);
      reportDate = new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
    } else {
      reportDate = new Date(date);
    }

    if (isNaN(reportDate.getTime())) {
      reportDate = new Date();
    }

    // Process readings
    const formattedReadings = (readings || []).map((rd: any) => ({
      strapLine: String(rd.strapLine || rd.strapNo || '1ST').toUpperCase(),
      timeSlot: String(rd.timeSlot || '08:30').trim(),
      thicknessMm: rd.thicknessMm !== undefined && rd.thicknessMm !== null && rd.thicknessMm !== '' ? Number(rd.thicknessMm) : null,
      widthMm: rd.widthMm !== undefined && rd.widthMm !== null && rd.widthMm !== '' ? Number(rd.widthMm) : null,
      gpm: rd.gpm !== undefined && rd.gpm !== null && rd.gpm !== '' ? Number(rd.gpm) : null,
      splitTest: rd.splitTest ? String(rd.splitTest).trim() : null,
      tensileStrength: rd.tensileStrength !== undefined && rd.tensileStrength !== null && rd.tensileStrength !== '' 
        ? Number(rd.tensileStrength) 
        : (rd.tensileKgf !== undefined && rd.tensileKgf !== null && rd.tensileKgf !== '' ? Number(rd.tensileKgf) : null),
      peakLoad: rd.peakLoad !== undefined && rd.peakLoad !== null && rd.peakLoad !== '' ? Number(rd.peakLoad) : null,
      elongationPct: rd.elongationPct !== undefined && rd.elongationPct !== null && rd.elongationPct !== '' ? Number(rd.elongationPct) : null,
      remarks: rd.remarks ? String(rd.remarks).trim() : null
    }));

    const created = await prisma.machineQcReport.create({
      data: {
        date: reportDate,
        shift: shift === 'NIGHT' ? Shift.NIGHT : Shift.DAY,
        machineNo: machineInfo.code,
        machineLetter: machineInfo.letter,
        productName: productName ? String(productName).trim() : 'PET STRAP',
        batchNo: batchNo ? String(batchNo).trim() : null,
        strapSize: strapSize ? String(strapSize).trim() : (req.body.size ? String(req.body.size).trim() : '19.00 X 1.00 mm'),
        color: color ? String(color).trim() : 'Green',
        operatorName: operatorName ? String(operatorName).trim() : null,
        inspectorName: inspectorName ? String(inspectorName).trim() : null,
        weightKg: weightKg ? Number(weightKg) : null,
        surfaceType: surfaceType || 'Plain',
        status: status || 'PASSED',
        remarks: remarks ? String(remarks).trim() : null,
        readings: {
          create: formattedReadings
        }
      },
      include: {
        readings: true
      }
    });

    res.status(201).json({
      message: 'Quality measurement report created successfully',
      report: created
    });
  } catch (error: any) {
    console.error('Error creating QC report:', error);
    res.status(500).json({ error: error.message || 'Failed to create QC report' });
  }
});

/**
 * POST /api/machine-qc/bulk-upload
 * Bulk uploads daily QC reports from parsed Excel rows
 */
router.post('/bulk-upload', async (req: Request, res: Response) => {
  try {
    const { reports } = req.body;
    if (!Array.isArray(reports) || reports.length === 0) {
      return res.status(400).json({ error: 'No reports provided for bulk upload' });
    }

    let createdCount = 0;
    let readingsCount = 0;

    for (const item of reports) {
      if (!item.date) continue;
      const machineInfo = normalizeMachine(item.machineNo);
      const [y, m, d] = String(item.date).split('-').map(Number);
      const reportDate = new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));

      const formattedReadings = (item.readings || []).map((rd: any) => ({
        strapLine: String(rd.strapLine || '1ST').toUpperCase(),
        timeSlot: String(rd.timeSlot || '08:30').trim(),
        thicknessMm: rd.thicknessMm !== undefined && rd.thicknessMm !== null && rd.thicknessMm !== '' ? Number(rd.thicknessMm) : null,
        widthMm: rd.widthMm !== undefined && rd.widthMm !== null && rd.widthMm !== '' ? Number(rd.widthMm) : null,
        gpm: rd.gpm !== undefined && rd.gpm !== null && rd.gpm !== '' ? Number(rd.gpm) : null,
        splitTest: rd.splitTest ? String(rd.splitTest).trim() : null,
        tensileStrength: rd.tensileStrength !== undefined && rd.tensileStrength !== null && rd.tensileStrength !== '' ? Number(rd.tensileStrength) : null,
        peakLoad: rd.peakLoad !== undefined && rd.peakLoad !== null && rd.peakLoad !== '' ? Number(rd.peakLoad) : null,
        elongationPct: rd.elongationPct !== undefined && rd.elongationPct !== null && rd.elongationPct !== '' ? Number(rd.elongationPct) : null,
        remarks: rd.remarks ? String(rd.remarks).trim() : null
      }));

      await prisma.machineQcReport.create({
        data: {
          date: reportDate,
          shift: item.shift === 'NIGHT' ? Shift.NIGHT : Shift.DAY,
          machineNo: machineInfo.code,
          machineLetter: machineInfo.letter,
          productName: item.productName || 'PET STRAP',
          batchNo: item.batchNo || null,
          strapSize: item.strapSize || '19.00 X 1.00 mm',
          color: item.color || 'Green',
          operatorName: item.operatorName || null,
          inspectorName: item.inspectorName || null,
          weightKg: item.weightKg ? Number(item.weightKg) : null,
          surfaceType: item.surfaceType || 'Plain',
          status: item.status || 'PASSED',
          remarks: item.remarks || 'Imported via Excel Bulk Upload',
          readings: {
            create: formattedReadings
          }
        }
      });

      createdCount++;
      readingsCount += formattedReadings.length;
    }

    res.json({
      message: `Successfully imported ${createdCount} QC report(s) with ${readingsCount} measurement readings`,
      createdCount,
      readingsCount
    });
  } catch (error: any) {
    console.error('Error during QC bulk upload:', error);
    res.status(500).json({ error: error.message || 'Failed to process bulk upload' });
  }
});

/**
 * DELETE /api/machine-qc/reports/:id
 * Delete QC report and cascaded readings
 */
router.delete('/reports/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    await prisma.machineQcReport.delete({
      where: { id }
    });
    res.json({ message: 'Quality measurement report deleted successfully' });
  } catch (error: any) {
    console.error('Error deleting QC report:', error);
    res.status(500).json({ error: error.message || 'Failed to delete QC report' });
  }
});

export default router;
