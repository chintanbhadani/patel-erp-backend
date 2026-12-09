import { Router, Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';

const router = Router();
const prisma = new PrismaClient();

export function classifyMaterialGrade(itemName?: string | null, itemCode?: string | null, explicitGrade?: string | null): string {
  const g = String(explicitGrade || '').trim().toUpperCase();
  if (['F', 'V', 'G', 'M', 'E', 'PKG'].includes(g)) return g;

  const text = `${itemName || ''} ${itemCode || ''}`.toLowerCase();
  if (text.includes('paper core') || text.includes('core') || text.includes('patta') || text.includes('bag') || text.includes('pallet') || text.startsWith('pkg-')) return 'PKG';
  if (text.includes('virgin') || text.includes('chips') || text.includes('granule') || text.includes('rm-vrg')) return 'V';
  if (text.includes('grinder') || text.includes('regrind') || text.includes('reground')) return 'G';
  if (text.includes('masterbatch') || text.includes('pigment') || text.includes('colour') || text.includes('color') || text.includes('mb')) return 'M';
  if (text.includes('endera') || text.includes('additive') || text.includes('modifier')) return 'E';
  if (text.includes('flake') || text.includes('bottle') || text.includes('recycled')) return 'F';
  return 'F';
}

async function syncBomToOrderItem(bom: {
  id: string;
  bomNumber: string;
  productionOrderNo?: string | null;
  orderItemSrNo?: number | null;
}) {
  if (!bom.productionOrderNo) return;
  const order = await prisma.productionOrder.findFirst({
    where: {
      OR: [
        { orderNumber: { equals: bom.productionOrderNo, mode: 'insensitive' } },
        { id: bom.productionOrderNo }
      ]
    },
    include: { items: true }
  });
  if (!order || !order.items.length) return;

  const targetItem = bom.orderItemSrNo
    ? order.items.find(it => (it.srNo || 1) === bom.orderItemSrNo)
    : order.items[0];
  if (!targetItem) return;

  await prisma.productionOrderItem.update({
    where: { id: targetItem.id },
    data: {
      bomId: bom.id,
      bomNumber: bom.bomNumber
    }
  });
}

async function upsertBomRecord(payload: any) {
  const bomNumber = String(payload.bomNumber || '').trim() || `BOM/PET/${Math.floor(100 + Math.random() * 900)}`;
  const rawItems: any[] = Array.isArray(payload.items) ? payload.items : [];
  const batchQty = Number(payload.batchQuantity) > 0 ? Number(payload.batchQuantity) : 100;

  const formattedItems = rawItems
    .filter(it => it && (String(it.itemName || '').trim() !== '' || String(it.itemCode || '').trim() !== '' || Number(it.quantity) > 0))
    .map(it => {
      const qty = Number(it.quantity) || 0;
      const unitCost = Number(it.unitCost) || 0;
      const totalCost = Number(it.totalCost) || Number((qty * unitCost).toFixed(2));
      return {
        itemCode: it.itemCode ? String(it.itemCode).trim() : null,
        itemName: String(it.itemName || it.itemCode || 'Raw Material').trim(),
        gradeCode: classifyMaterialGrade(it.itemName, it.itemCode, it.gradeCode),
        quantity: qty,
        uom: String(it.uom || 'KG'),
        unitCost,
        scrapPercentage: Number(it.scrapPercentage) || 0,
        totalCost,
        dimensionText: it.dimensionText ? String(it.dimensionText) : null
      };
    });

  const totalCost = Number(formattedItems.reduce((sum, it) => sum + it.totalCost, 0).toFixed(2));
  const costPerUnit = batchQty > 0 ? Number((totalCost / batchQty).toFixed(2)) : 0;

  const existing = await prisma.bom.findFirst({
    where: {
      OR: [
        ...(payload.id ? [{ id: String(payload.id) }] : []),
        { bomNumber: { equals: bomNumber, mode: 'insensitive' } }
      ]
    }
  });

  const baseData = {
    bomNumber,
    productionOrderNo: payload.productionOrderNo ? String(payload.productionOrderNo).trim() : null,
    orderItemSrNo: payload.orderItemSrNo !== undefined && payload.orderItemSrNo !== null ? Number(payload.orderItemSrNo) : null,
    customerName: payload.customerName ? String(payload.customerName).trim() : null,
    finishedGoodId: payload.finishedGoodId ? String(payload.finishedGoodId) : null,
    finishedGoodSku: payload.finishedGoodSku ? String(payload.finishedGoodSku).trim() : null,
    finishedGoodName: String(payload.finishedGoodName || 'PET Strap').trim(),
    batchQuantity: batchQty,
    uom: String(payload.uom || 'KG'),
    totalCost,
    costPerUnit,
    remarks: payload.remarks ? String(payload.remarks) : null,
    imageUrl: payload.imageUrl ? String(payload.imageUrl) : null,
    attachments: Array.isArray(payload.attachments) ? payload.attachments : [],
    tags: Array.isArray(payload.tags) ? payload.tags : [],
    status: String(payload.status || 'Active')
  };

  let saved;
  if (existing) {
    saved = await prisma.$transaction(async tx => {
      await tx.bomItem.deleteMany({ where: { bomId: existing.id } });
      return tx.bom.update({
        where: { id: existing.id },
        data: {
          ...baseData,
          items: { create: formattedItems }
        },
        include: { items: true }
      });
    });
  } else {
    saved = await prisma.bom.create({
      data: {
        ...(payload.id && /^[0-9a-f-]{36}$/i.test(String(payload.id)) ? { id: String(payload.id) } : {}),
        ...baseData,
        items: { create: formattedItems }
      },
      include: { items: true }
    });
  }

  await syncBomToOrderItem(saved);
  return saved;
}

// GET /api/boms - List all BOMs
router.get('/', async (_req: Request, res: Response) => {
  try {
    const boms = await prisma.bom.findMany({
      include: { items: true },
      orderBy: { updatedAt: 'desc' }
    });
    res.json({ success: true, data: boms });
  } catch (error: any) {
    console.error('Error listing BOMs:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// GET /api/boms/:id - Fetch single BOM by id or bomNumber
router.get('/:id', async (req: Request, res: Response) => {
  try {
    const raw = String(req.params.id || '').trim();
    const bom = await prisma.bom.findFirst({
      where: {
        OR: [{ id: raw }, { bomNumber: { equals: raw, mode: 'insensitive' } }]
      },
      include: { items: true }
    });
    if (!bom) {
      return res.status(404).json({ success: false, message: 'BOM not found' });
    }
    return res.json({ success: true, data: bom });
  } catch (error: any) {
    console.error('Error fetching BOM:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// POST /api/boms - Create or update a BOM in PostgreSQL
router.post('/', async (req: Request, res: Response) => {
  try {
    const saved = await upsertBomRecord(req.body || {});
    res.status(201).json({ success: true, data: saved });
  } catch (error: any) {
    console.error('Error saving BOM:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// POST /api/boms/bulk - Sync multiple BOMs to PostgreSQL
router.post('/bulk', async (req: Request, res: Response) => {
  try {
    const list: any[] = Array.isArray(req.body?.boms) ? req.body.boms : [];
    const results = [];
    for (const item of list) {
      if (!item || (!item.bomNumber && !item.finishedGoodName)) continue;
      results.push(await upsertBomRecord(item));
    }
    res.json({ success: true, count: results.length, data: results });
  } catch (error: any) {
    console.error('Error syncing BOMs:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// DELETE /api/boms/:id - Delete a BOM
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id || '').trim();
    const existing = await prisma.bom.findFirst({
      where: { OR: [{ id }, { bomNumber: { equals: id, mode: 'insensitive' } }] }
    });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'BOM not found' });
    }
    await prisma.bom.delete({ where: { id: existing.id } });
    return res.json({ success: true, message: 'BOM deleted' });
  } catch (error: any) {
    console.error('Error deleting BOM:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
