import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import dotenv from 'dotenv';
import { setupIotScaleListener } from './services/iotScaleListener';
import { authorizeRole } from './middleware/auth';
import jobsRouter from './routes/jobs';
import inventoryRouter from './routes/inventory';
import authRouter from './routes/auth';
import clientsRouter from './routes/clients';
import outlookRouter from './routes/outlook';
import expenseRouter from './routes/expense.routes';
import invoiceRouter from './routes/invoice.routes';
import categoryRouter from './routes/category.routes';
import supplierRouter from './routes/supplier.routes';
import unitRouter from './routes/unit.routes';
import skuMasterRouter from './routes/skuMaster.routes';
import productRouter from './routes/product.routes';
import activityRouter from './routes/activity.routes';
import stockEntryRouter from './routes/stockEntry.routes';
import grnRouter from './routes/grn.routes';
import uploadRouter from './routes/upload.routes';
import materialRequestRouter from './routes/materialRequest.routes';
import purchaseOrderRouter from './routes/purchaseOrder.routes';
import userRouter from './routes/user.routes';
import roleRouter from './routes/role.routes';
import partOfRouter from './routes/partOf.routes';
import subPartOfRouter from './routes/subPartOf.routes';
import productionOrderRouter from './routes/productionOrder.routes';
import stickerConfigRouter from './routes/stickerCodeConfig.routes';
import weighmentLedgerRouter from './routes/weighmentLedger.routes';
import inquiryRouter from './routes/inquiry.routes';
import transporterRouter from './routes/transporter.routes';
import machineRouter from './routes/machine.routes';
import coreRouter from './routes/core.routes';
import dieRouter from './routes/die.routes';
import gradeRouter from './routes/grade.routes';
import dailyPlantLogRouter from './routes/dailyPlantLog.routes';
import rawMaterialConsumptionRouter from './routes/rawMaterialConsumption.routes';
import machineQcRouter from './routes/machineQc.routes';
import grinderRouter from './routes/grinder.routes';
import bomRouter from './routes/bom.routes';
import productionReconciliationRouter from './routes/productionReconciliation.routes';
import cron from 'node-cron';

dotenv.config();

const app = express();
const server = http.createServer(app);

// Setup Socket.io for web dashboard (HTTP Server)
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Routes setup
app.get('/health', (req, res) => {
  res.json({ status: 'OK', message: 'Manufacturing ERP Backend Running' });
});

// Example of guarded route
app.get('/api/financials', authorizeRole('PLANT_ADMIN'), (req, res) => {
  res.json({ data: 'Sensitive financial data' });
});

app.use('/api/auth', authRouter);
app.use('/api/users', userRouter);
app.use('/api/roles', roleRouter);
app.use('/api/jobs', jobsRouter);
app.use('/api/inventory', inventoryRouter); // Plant Inventory (Raw Materials)
app.use('/api/products', productRouter); // Product Inventory (Aura ERP)
app.use('/api/clients', clientsRouter);
app.use('/api/outlook', outlookRouter);
app.use('/api/expenses', expenseRouter);
app.use('/api/invoices', invoiceRouter);
app.use('/api/categories', categoryRouter);
app.use('/api/part-of', partOfRouter);
app.use('/api/sub-part-of', subPartOfRouter);
app.use('/api/suppliers', supplierRouter);
app.use('/api/units', unitRouter);
app.use('/api/skuMaster', skuMasterRouter);
app.use('/api/activities', activityRouter);
app.use('/api/stock-entries', stockEntryRouter);
app.use('/api/grn', grnRouter);
app.use('/api/upload', uploadRouter);
app.use('/api/material-request', materialRequestRouter);
app.use('/api/purchase-orders', purchaseOrderRouter);
app.use('/api/production-orders', productionOrderRouter);
app.use('/api/sticker-config', stickerConfigRouter);
app.use('/api/weighment-ledger', weighmentLedgerRouter);
app.use('/api/inquiries', inquiryRouter);
app.use('/api/transporters', transporterRouter);
app.use('/api/machines', machineRouter);
app.use('/api/cores', coreRouter);
app.use('/api/dies', dieRouter);
app.use('/api/grades', gradeRouter);
app.use('/api/daily-plant-log', dailyPlantLogRouter);
app.use('/api/raw-material-consumption', rawMaterialConsumptionRouter);
app.use('/api/machine-qc', machineQcRouter);
app.use('/api/api/machine-qc', machineQcRouter);
app.use('/api/grinder', grinderRouter);
app.use('/api/api/grinder', grinderRouter);
app.use('/api/boms', bomRouter);
app.use('/api/production-reconciliation', productionReconciliationRouter);

// Start IoT Scale Listener (TCP Server)
const IOT_SCALE_PORT = Number(process.env.IOT_SCALE_PORT) || 9000;
setupIotScaleListener(io, IOT_SCALE_PORT);

// Schedule Cron Job for 12 PM (noon) every day
cron.schedule('0 12 * * *', async () => {
  console.log('Running daily Outlook contacts sync...');
  try {
    const { PrismaClient } = require('@prisma/client');
    const { Client } = require('@microsoft/microsoft-graph-client');
    require('isomorphic-fetch');
    const prisma = new PrismaClient();
    
    const connections = await prisma.outlookConnection.findMany();
    for (const conn of connections) {
      try {
        const client = Client.init({ authProvider: (done: any) => done(null, conn.accessToken) });
        const contactsRes = await client.api('/me/contacts')
          .select('displayName,companyName,emailAddresses,businessPhones,mobilePhone')
          .top(100).get();
        
        let syncedCount = 0;
        for (const contact of contactsRes.value) {
          const email = contact.emailAddresses?.[0]?.address;
          const phone = contact.mobilePhone || contact.businessPhones?.[0];
          const companyName = contact.companyName || contact.displayName || 'Unknown Company';
          
          if (email || phone) {
            const conditions: any[] = [];
            if (email) conditions.push({ email });
            if (phone) conditions.push({ phone });
            
            const existing = await prisma.client.findFirst({ where: { OR: conditions } });
            if (!existing) {
              await prisma.client.create({
                data: { companyName, email, phone, assignedRepId: conn.userId }
              });
              syncedCount++;
            }
          }
        }
        console.log(`Synced ${syncedCount} contacts for user ${conn.userId}`);
      } catch (err) {
        console.error(`Error syncing for user ${conn.userId}:`, err);
      }
    }
  } catch (error) {
    console.error('Cron job error:', error);
  }
});

const PORT = process.env.PORT || 4000;
server.listen(PORT, () => {
  console.log(`HTTP API Server running on port ${PORT}`);
});
