// Synthetic Multi-Clinic Capacity Seeding Script (Section 7 Load Plan)
// Populates small & large clinic histories in staging/local PostgreSQL (never real patient data)
// and emits scripts/capacity/.seed-manifest.json for load-test.k6.js.
import { createHash, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const backendPkgPath = resolve(__dirname, '../../backend/package.json');
const require = createRequire(backendPkgPath);
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');

const args = process.argv.slice(2);
const argVal = (name, fallback) => {
  const prefix = `--${name}=`;
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
};

const allowStaging = args.includes('--allow-staging');
const databaseUrl = argVal('database-url', process.env.DATABASE_URL || '').trim();
if (!databaseUrl) {
  throw new Error('DATABASE_URL (or --database-url=...) is required to seed capacity test fixtures.');
}

const parsedDb = new URL(databaseUrl);
const isLocalDb = ['127.0.0.1', 'localhost', '::1'].includes(parsedDb.hostname);
if (!isLocalDb && !allowStaging) {
  throw new Error(
    `Refusing to seed non-local database (${parsedDb.hostname}) without explicit --allow-staging flag. Never run against production customer data.`,
  );
}

const smallPatientCount = Math.max(5, parseInt(process.env.SMALL_PATIENTS || argVal('small-patients', '25'), 10) || 25);
const largePatientCount = Math.max(20, parseInt(process.env.LARGE_PATIENTS || argVal('large-patients', '250'), 10) || 250);
const outPath = resolve(__dirname, argVal('out', '.seed-manifest.json'));
const syntheticPassword = process.env.CAPACITY_SEED_PASSWORD || 'CapLoad#Staging2026!';

const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });

async function seedClinic({ label, patientCount, passwordHash }) {
  const tag = randomUUID().slice(0, 6);
  const clinic = await prisma.clinic.create({
    data: {
      name: `Capacity Synthetic Clinic (${label} ${tag})`,
      slug: `cap-${label}-${tag}`,
      phone: '0000000000',
      email: `cap-${label}-${tag}@example.test`,
      status: 'ACTIVE',
      timezone: 'Asia/Kolkata',
    },
  });

  const doctorEmail = `cap-doc-${label}-${tag}@example.test`;
  const doctor = await prisma.user.create({
    data: {
      clinicId: clinic.id,
      email: doctorEmail,
      fullName: `Synthetic Practitioner ${label}`,
      passwordHash,
      role: 'ORGANIZATION_ADMIN',
      isPrimaryContact: true,
      practitionerVerifiedAt: new Date(),
      practitionerRegistration: `SYN-${label.toUpperCase()}-${tag}`,
      emailVerifiedAt: new Date(),
    },
  });

  const tariff = await prisma.serviceTariff.create({
    data: {
      clinicId: clinic.id,
      code: `SYN-${tag.toUpperCase()}`,
      name: `Synthetic Consultation (${tag})`,
      category: 'Consultation',
      standardFee: 500,
      gstClass: 'EXEMPT',
      gstRate: 0,
      isActive: true,
    },
  });

  const batchNumber = `SYN-BATCH-${tag.toUpperCase()}`;
  const item = await prisma.inventoryItem.create({
    data: {
      clinicId: clinic.id,
      sku: `SYN-SKU-${tag}`,
      name: 'Synthetic Nitrile Gloves',
      category: 'Consumables',
      unit: 'box',
      totalStock: 100000,
      reorderLevel: 100,
      costPerUnit: 250,
    },
  });
  await prisma.inventoryBatch.create({
    data: {
      clinicId: clinic.id,
      itemId: item.id,
      batchNumber,
      expiryDate: '2032-12-31',
      quantity: 100000,
    },
  });

  const patientIds = [];
  for (let i = 0; i < patientCount; i++) {
    const useAgeOnly = i % 5 === 0;
    const pat = await prisma.patient.create({
      data: {
        clinicId: clinic.id,
        patientCode: `CAP-${label.toUpperCase()}-${String(i + 1).padStart(4, '0')}`,
        firstName: 'Synthetic',
        lastName: `Patient${i + 1}`,
        dateOfBirth: useAgeOnly ? null : new Date(Date.UTC(1975 + (i % 35), i % 12, 1 + (i % 28))),
        age: useAgeOnly ? 20 + (i % 50) : null,
        mobile: `9000${String(100000 + i).slice(0, 6)}`,
        gender: i % 2 === 0 ? 'FEMALE' : 'MALE',
      },
    });
    patientIds.push(pat.id);

    // Seed baseline appointments & clinical history for realistic search/history/report load
    if (i < Math.min(patientCount, 40)) {
      const start = new Date(Date.UTC(2030, (i % 10), 1 + (i % 20), 4 + (i % 6), 0, 0));
      const end = new Date(start.getTime() + 30 * 60000);
      await prisma.appointment.create({
        data: {
          clinicId: clinic.id,
          patientId: pat.id,
          doctorId: doctor.id,
          operatoryChair: `Chair ${(i % 3) + 1}`,
          startTime: start,
          endTime: end,
          durationMinutes: 30,
          status: i % 2 === 0 ? 'COMPLETED' : 'SCHEDULED',
          visitType: 'Checkup',
        },
      });
      await prisma.clinicalNote.create({
        data: {
          clinicId: clinic.id,
          patientId: pat.id,
          doctorId: doctor.id,
          noteNumber: `CN-CAP-${tag}-${i + 1}`,
          chiefComplaint: 'Synthetic sensitivity checkup',
          primaryDiagnosis: 'Dentin hypersensitivity',
        },
      });
      await prisma.prescription.create({
        data: {
          clinicId: clinic.id,
          patientId: pat.id,
          doctorId: doctor.id,
          prescriptionNumber: `RX-CAP-${tag}-${i + 1}`,
          diagnosis: 'Synthetic mild gingivitis',
          items: {
            create: [
              {
                medicineName: 'Warm Saline Rinse',
                dosage: '10 ml',
                route: 'Oral',
                frequency: 'BID',
                duration: '5 days',
              },
            ],
          },
        },
      });
    }
  }

  return {
    label,
    clinicId: clinic.id,
    email: doctorEmail,
    password: syntheticPassword,
    doctorId: doctor.id,
    tariffId: tariff.id,
    inventoryItemId: item.id,
    batchNumber,
    patientCount: patientIds.length,
    samplePatientIds: patientIds.slice(0, 50),
  };
}

try {
  await prisma.$connect();
  const passwordHash = await bcrypt.hash(syntheticPassword, 8);
  const smallClinic = await seedClinic({ label: 'small', patientCount: smallPatientCount, passwordHash });
  const largeClinic = await seedClinic({ label: 'large', patientCount: largePatientCount, passwordHash });

  const manifest = {
    seededAt: new Date().toISOString(),
    databaseHostHash: createHash('sha256').update(parsedDb.hostname).digest('hex').slice(0, 12),
    clinics: [smallClinic, largeClinic],
  };

  await writeFile(outPath, JSON.stringify(manifest, null, 2));
  console.log(
    JSON.stringify(
      {
        status: 'seeded',
        manifestPath: outPath,
        clinics: manifest.clinics.map((c) => ({
          label: c.label,
          clinicId: c.clinicId,
          patientCount: c.patientCount,
        })),
      },
      null,
      2,
    ),
  );
} finally {
  await prisma.$disconnect();
}
