import { Router, Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';

const router = Router();
const prisma = new PrismaClient();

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

// Date normalization helper (supports DD.MM.YYYY, DD/MM/YYYY, YYYY-MM-DD, or ISO)
function normalizeDate(rawDate: any): { dateObj: Date; dateStr: string; isOff: boolean } {
  if (!rawDate) {
    const d = new Date();
    return { dateObj: d, dateStr: d.toISOString().slice(0, 10), isOff: false };
  }

  const str = String(rawDate).trim().toUpperCase();
  if (str === 'OF' || str === 'OFF' || str === 'HOLIDAY') {
    const d = new Date();
    return { dateObj: d, dateStr: '', isOff: true };
  }

  if (str.includes('.')) {
    const parts = str.split('.');
    if (parts.length === 3) {
      const d = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10);
      const y = parseInt(parts[2], 10);
      const fullY = y < 100 ? 2000 + y : y;
      const dateObj = new Date(Date.UTC(fullY, m - 1, d, 0, 0, 0, 0));
      return {
        dateObj,
        dateStr: `${fullY}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
        isOff: false
      };
    }
  }

  if (str.includes('/')) {
    const parts = str.split('/');
    if (parts.length === 3) {
      const d = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10);
      const y = parseInt(parts[2], 10);
      const fullY = y < 100 ? 2000 + y : y;
      const dateObj = new Date(Date.UTC(fullY, m - 1, d, 0, 0, 0, 0));
      return {
        dateObj,
        dateStr: `${fullY}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
        isOff: false
      };
    }
  }

  if (str.includes('-')) {
    const parts = str.split('T')[0].split('-');
    if (parts.length === 3) {
      const y = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10);
      const d = parseInt(parts[2], 10);
      const dateObj = new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
      return {
        dateObj,
        dateStr: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
        isOff: false
      };
    }
  }

  const fallback = new Date(rawDate);
  if (!isNaN(fallback.getTime())) {
    return {
      dateObj: fallback,
      dateStr: fallback.toISOString().slice(0, 10),
      isOff: false
    };
  }

  const d = new Date();
  return { dateObj: d, dateStr: d.toISOString().slice(0, 10), isOff: false };
}

/**
 * GET /api/grinder/analytics
 * Aggregated analytics and time series for grinder production
 */
router.get('/analytics', async (req: Request, res: Response) => {
  try {
    const { rangeStart, rangeEnd, periodLabel, monthStr } = parseDateRange(req.query);
    const { vendorOrTitle } = req.query;

    const where: any = {
      date: {
        gte: rangeStart,
        lte: rangeEnd
      }
    };

    if (vendorOrTitle && typeof vendorOrTitle === 'string' && vendorOrTitle.trim() && vendorOrTitle !== 'ALL') {
      where.vendorOrTitle = { contains: vendorOrTitle.trim(), mode: 'insensitive' };
    }

    const entries = await prisma.grinderLogEntry.findMany({
      where,
      orderBy: [
        { date: 'asc' },
        { sno: 'asc' }
      ]
    });

    let totalKg = 0;
    let totalBags = 0;
    let totalBhukiKg = 0;
    let totalRooKg = 0;
    let totalPavdarKg = 0;
    let totalPlantWeightKg = 0;
    let activeDays = 0;
    let offDays = 0;

    let sumWastePct = 0;
    let countWastePct = 0;

    const dailySeries = entries.map(e => {
      const isOff = e.isOffDay;
      if (isOff) {
        offDays++;
      } else {
        activeDays++;
      }

      const eTotal = Number(e.totalKg) || 0;
      const eBags = Number(e.bagCount) || 0;
      const eBhuki = Number(e.bhukiKg) || 0;
      const eRoo = Number(e.rooKg) || 0;
      const ePavdar = Number(e.pavdarKg) || 0;
      const ePlantWe = Number(e.plantWeightKg) || 0;
      const eWastePct = Number(e.wastePct) || 0;

      if (!isOff) {
        totalKg += eTotal;
        totalBags += eBags;
        totalBhukiKg += eBhuki;
        totalRooKg += eRoo;
        totalPavdarKg += ePavdar;
        totalPlantWeightKg += ePlantWe;

        if (eWastePct > 0) {
          sumWastePct += eWastePct;
          countWastePct++;
        }
      }

      const dateStr = e.date ? e.date.toISOString().slice(0, 10) : '';
      const dayNum = e.date ? e.date.getUTCDate() : (e.sno || 1);

      return {
        id: e.id,
        date: dateStr,
        day: dayNum,
        sno: e.sno || dayNum,
        bagCount: eBags,
        bagWeightKg: Number(e.bagWeightKg) || 25,
        totalKg: eTotal,
        bhukiKg: eBhuki,
        rooKg: eRoo,
        pavdarKg: ePavdar,
        wasteTotalKg: Number((eBhuki + eRoo + ePavdar).toFixed(2)),
        wastePct: eWastePct,
        plantWeightKg: ePlantWe,
        isOffDay: isOff,
        remarks: e.remarks || ''
      };
    });

    const totalWasteKg = Number((totalBhukiKg + totalRooKg + totalPavdarKg).toFixed(2));
    const avgWastePct = countWastePct > 0 ? Number((sumWastePct / countWastePct).toFixed(2)) : 0;
    const plantUtilizationPct = totalKg > 0 ? Number(((totalPlantWeightKg / totalKg) * 100).toFixed(1)) : 0;

    res.json({
      periodLabel,
      month: monthStr,
      startDate: rangeStart.toISOString().slice(0, 10),
      endDate: rangeEnd.toISOString().slice(0, 10),
      summary: {
        totalKg: Number(totalKg.toFixed(2)),
        totalBags,
        totalBhukiKg: Number(totalBhukiKg.toFixed(2)),
        totalRooKg: Number(totalRooKg.toFixed(2)),
        totalPavdarKg: Number(totalPavdarKg.toFixed(2)),
        totalWasteKg,
        avgWastePct,
        totalPlantWeightKg: Number(totalPlantWeightKg.toFixed(2)),
        plantUtilizationPct,
        activeDays,
        offDays,
        totalEntries: entries.length
      },
      dailySeries
    });
  } catch (error: any) {
    console.error('Error fetching grinder analytics:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch grinder analytics' });
  }
});

/**
 * GET /api/grinder/logs
 * List grinder logs with optional date range & search
 */
router.get('/logs', async (req: Request, res: Response) => {
  try {
    const { rangeStart, rangeEnd } = parseDateRange(req.query);
    const { search, vendorOrTitle } = req.query;

    const where: any = {
      date: {
        gte: rangeStart,
        lte: rangeEnd
      }
    };

    if (vendorOrTitle && typeof vendorOrTitle === 'string' && vendorOrTitle.trim() && vendorOrTitle !== 'ALL') {
      where.vendorOrTitle = { contains: vendorOrTitle.trim(), mode: 'insensitive' };
    }

    if (search && typeof search === 'string' && search.trim()) {
      const q = search.trim();
      where.OR = [
        { remarks: { contains: q, mode: 'insensitive' } },
        { vendorOrTitle: { contains: q, mode: 'insensitive' } }
      ];
    }

    const logs = await prisma.grinderLogEntry.findMany({
      where,
      orderBy: [
        { date: 'asc' },
        { sno: 'asc' }
      ]
    });

    res.json({ logs });
  } catch (error: any) {
    console.error('Error fetching grinder logs:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch grinder logs' });
  }
});

/**
 * POST /api/grinder/logs
 * Create or log single day grinder entry
 */
router.post('/logs', async (req: Request, res: Response) => {
  try {
    const {
      date,
      vendorOrTitle,
      sno,
      bagCount,
      bagWeightKg,
      totalKg,
      bhukiKg,
      rooKg,
      pavdarKg,
      wastePct,
      plantWeightKg,
      productionOrderId,
      scrapSource,
      isOffDay,
      remarks,
      sourceBatch
    } = req.body;

    const { dateObj, isOff } = normalizeDate(date);
    const off = isOffDay !== undefined ? Boolean(isOffDay) : isOff;

    const bCount = off ? 0 : (bagCount !== undefined && bagCount !== '' ? Number(bagCount) : 0);
    const bWeight = bagWeightKg !== undefined && bagWeightKg !== '' ? Number(bagWeightKg) : 25;
    const calcTotal = off ? 0 : (totalKg !== undefined && totalKg !== '' ? Number(totalKg) : bCount * bWeight);

    const created = await prisma.grinderLogEntry.create({
      data: {
        date: dateObj,
        vendorOrTitle: vendorOrTitle ? String(vendorOrTitle).trim() : 'GRINDER FLAKES',
        sno: sno ? Number(sno) : null,
        bagCount: bCount,
        bagWeightKg: bWeight,
        totalKg: calcTotal,
        bhukiKg: bhukiKg !== undefined && bhukiKg !== '' ? Number(bhukiKg) : null,
        rooKg: rooKg !== undefined && rooKg !== '' ? Number(rooKg) : null,
        pavdarKg: pavdarKg !== undefined && pavdarKg !== '' ? Number(pavdarKg) : null,
        wastePct: wastePct !== undefined && wastePct !== '' ? Number(wastePct) : null,
        plantWeightKg: plantWeightKg !== undefined && plantWeightKg !== '' ? Number(plantWeightKg) : null,
        productionOrderId: productionOrderId ? String(productionOrderId).trim() : null,
        scrapSource: scrapSource ? String(scrapSource).trim() : null,
        isOffDay: off,
        remarks: remarks ? String(remarks).trim() : null,
        sourceBatch: sourceBatch ? String(sourceBatch).trim() : null
      }
    });

    res.status(201).json({ message: 'Grinder log created successfully', log: created });
  } catch (error: any) {
    console.error('Error creating grinder log:', error);
    res.status(500).json({ error: error.message || 'Failed to create grinder log' });
  }
});

/**
 * PUT /api/grinder/logs/:id
 * Update grinder log entry
 */
router.put('/logs/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const {
      date,
      vendorOrTitle,
      sno,
      bagCount,
      bagWeightKg,
      totalKg,
      bhukiKg,
      rooKg,
      pavdarKg,
      wastePct,
      plantWeightKg,
      productionOrderId,
      scrapSource,
      isOffDay,
      remarks
    } = req.body;

    const updateData: any = {};
    if (date) {
      const { dateObj } = normalizeDate(date);
      updateData.date = dateObj;
    }
    if (vendorOrTitle !== undefined) updateData.vendorOrTitle = String(vendorOrTitle).trim();
    if (sno !== undefined) updateData.sno = sno ? Number(sno) : null;
    if (isOffDay !== undefined) updateData.isOffDay = Boolean(isOffDay);
    if (bagCount !== undefined) updateData.bagCount = Number(bagCount);
    if (bagWeightKg !== undefined) updateData.bagWeightKg = Number(bagWeightKg);
    if (totalKg !== undefined) updateData.totalKg = Number(totalKg);
    if (bhukiKg !== undefined) updateData.bhukiKg = bhukiKg !== '' ? Number(bhukiKg) : null;
    if (rooKg !== undefined) updateData.rooKg = rooKg !== '' ? Number(rooKg) : null;
    if (pavdarKg !== undefined) updateData.pavdarKg = pavdarKg !== '' ? Number(pavdarKg) : null;
    if (wastePct !== undefined) updateData.wastePct = wastePct !== '' ? Number(wastePct) : null;
    if (plantWeightKg !== undefined) updateData.plantWeightKg = plantWeightKg !== '' ? Number(plantWeightKg) : null;
    if (productionOrderId !== undefined) updateData.productionOrderId = productionOrderId ? String(productionOrderId).trim() : null;
    if (scrapSource !== undefined) updateData.scrapSource = scrapSource ? String(scrapSource).trim() : null;
    if (remarks !== undefined) updateData.remarks = remarks ? String(remarks).trim() : null;

    const updated = await prisma.grinderLogEntry.update({
      where: { id },
      data: updateData
    });

    res.json({ message: 'Grinder log updated successfully', log: updated });
  } catch (error: any) {
    console.error('Error updating grinder log:', error);
    res.status(500).json({ error: error.message || 'Failed to update grinder log' });
  }
});

/**
 * DELETE /api/grinder/logs/:id
 * Delete grinder log entry
 */
router.delete('/logs/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    await prisma.grinderLogEntry.delete({
      where: { id }
    });
    res.json({ message: 'Grinder log deleted successfully' });
  } catch (error: any) {
    console.error('Error deleting grinder log:', error);
    res.status(500).json({ error: error.message || 'Failed to delete grinder log' });
  }
});

/**
 * POST /api/grinder/bulk-upload
 * Bulk import Grinder Flakes Excel Sheet (multi-day monthly log)
 */
router.post('/bulk-upload', async (req: Request, res: Response) => {
  try {
    const { rows, defaultVendorOrTitle, defaultMonth, defaultDate } = req.body;

    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ error: 'No rows provided for bulk upload' });
    }

    const vendorTitle = defaultVendorOrTitle ? String(defaultVendorOrTitle).trim() : 'GRINDER FLAKES';
    let insertedCount = 0;
    let updatedCount = 0;
    const errors: string[] = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      // Skip empty or total rows
      const rawSno = row.sno || row.SNO || row['S.NO'] || row['SR.NO'] || row['SR NO'];
      const rawDate = row.date || row.DATE || row['Date'] || defaultDate;
      const rawRemark = String(row.remark || row.REMARK || row.remarks || '').trim();

      // Check if this is a TOTAL footer row
      if (String(rawSno).toUpperCase().includes('TOTAL') || String(rawDate).toUpperCase().includes('TOTAL')) {
        continue;
      }

      // Detect off days
      const isOff = String(rawDate).toUpperCase() === 'OF' || 
                    String(rawDate).toUpperCase() === 'OFF' || 
                    String(rawRemark).toUpperCase().includes('OFF') ||
                    String(rawRemark).toUpperCase() === 'OF';

      let dateObj: Date;
      if (isOff) {
        // Derive date from sno and defaultMonth if date says 'OF'
        const snoNum = Number(rawSno) || (i + 1);
        if (defaultMonth) {
          const [y, m] = defaultMonth.split('-').map(Number);
          dateObj = new Date(Date.UTC(y, m - 1, snoNum, 0, 0, 0, 0));
        } else if (defaultDate) {
          const norm = normalizeDate(defaultDate);
          dateObj = norm.dateObj;
        } else {
          dateObj = new Date();
        }
      } else {
        const norm = normalizeDate(rawDate || defaultDate);
        dateObj = norm.dateObj;
      }

      const sno = Number(rawSno) || (i + 1);
      const bagCount = isOff ? 0 : (row.bag || row.BAG || row.bags || row.bagCount ? Number(row.bag || row.BAG || row.bags || row.bagCount) : 0);
      const bagWeightKg = row.kg || row.KG || row.bagWeightKg ? Number(row.kg || row.KG || row.bagWeightKg) : 25;
      const totalKg = isOff ? 0 : (row.total || row.TOTAL || row.totalKg ? Number(row.total || row.TOTAL || row.totalKg) : bagCount * bagWeightKg);

      const bhukiKg = row.bhuki !== undefined && row.bhuki !== '' ? Number(row.bhuki || row.BHUKI) : (row.BHUKI !== undefined && row.BHUKI !== '' ? Number(row.BHUKI) : null);
      const rooKg = row.roo !== undefined && row.roo !== '' ? Number(row.roo || row.ROO) : (row.ROO !== undefined && row.ROO !== '' ? Number(row.ROO) : null);
      const pavdarKg = row.pavdar !== undefined && row.pavdar !== '' ? Number(row.pavdar || row.PAVDAR) : (row.PAVDAR !== undefined && row.PAVDAR !== '' ? Number(row.PAVDAR) : null);
      const wastePct = row.percenta !== undefined && row.percenta !== '' ? Number(row.percenta || row.PERCENTA) : (row.PERCENTA !== undefined && row.PERCENTA !== '' ? Number(row.PERCENTA) : null);
      const plantWeightKg = row.plantWe !== undefined && row.plantWe !== '' ? Number(row.plantWe || row['PLANT WE'] || row.PLANT_WE) : (row['PLANT WE'] !== undefined && row['PLANT WE'] !== '' ? Number(row['PLANT WE']) : null);

      try {
        // Upsert by date range (start of day to end of day) and vendor
        const startOfDay = new Date(Date.UTC(dateObj.getUTCFullYear(), dateObj.getUTCMonth(), dateObj.getUTCDate(), 0, 0, 0, 0));
        const endOfDay = new Date(Date.UTC(dateObj.getUTCFullYear(), dateObj.getUTCMonth(), dateObj.getUTCDate(), 23, 59, 59, 999));

        const existing = await prisma.grinderLogEntry.findFirst({
          where: {
            date: {
              gte: startOfDay,
              lte: endOfDay
            },
            vendorOrTitle: vendorTitle
          }
        });

        if (existing) {
          await prisma.grinderLogEntry.update({
            where: { id: existing.id },
            data: {
              sno,
              bagCount,
              bagWeightKg,
              totalKg,
              bhukiKg,
              rooKg,
              pavdarKg,
              wastePct,
              plantWeightKg,
              isOffDay: isOff,
              remarks: rawRemark || null
            }
          });
          updatedCount++;
        } else {
          await prisma.grinderLogEntry.create({
            data: {
              date: startOfDay,
              vendorOrTitle: vendorTitle,
              sno,
              bagCount,
              bagWeightKg,
              totalKg,
              bhukiKg,
              rooKg,
              pavdarKg,
              wastePct,
              plantWeightKg,
              isOffDay: isOff,
              remarks: rawRemark || null
            }
          });
          insertedCount++;
        }
      } catch (err: any) {
        errors.push(`Row ${i + 1}: ${err.message}`);
      }
    }

    res.json({
      message: `Grinder Excel upload completed. Inserted: ${insertedCount}, Updated: ${updatedCount}`,
      insertedCount,
      updatedCount,
      totalProcessed: rows.length,
      errors
    });
  } catch (error: any) {
    console.error('Error during grinder bulk upload:', error);
    res.status(500).json({ error: error.message || 'Failed to process grinder bulk upload' });
  }
});

export default router;
