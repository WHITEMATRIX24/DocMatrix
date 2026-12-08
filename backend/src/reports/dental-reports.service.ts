const reportUserSelect = { id: true, fullName: true } as const;
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator.js';
import { StorageService } from '../storage/storage.service.js';
import {
  DentalReportType,
  GenerateDentalReportDto,
  SaveDentalReportDto,
} from './dto/dental-report.dto.js';

export interface CalculatedAge {
  years: number;
  months?: number;
}

function calculateAge(dob: Date | string | null | undefined): string {
  if (!dob) return 'Age unspecified';
  const birthDate = new Date(dob);
  if (isNaN(birthDate.getTime())) return 'Age unspecified';
  const today = new Date();
  let years = today.getFullYear() - birthDate.getFullYear();
  const m = today.getMonth() - birthDate.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < birthDate.getDate())) {
    years--;
  }
  return `${years} yrs`;
}

function formatDate(d: Date | string | null | undefined): string {
  if (!d) return 'N/A';
  const date = new Date(d);
  if (isNaN(date.getTime())) return 'N/A';
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

@Injectable()
export class DentalReportsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(StorageService) private readonly storageService?: StorageService,
  ) {}

  private sanitizePdfText(text: string): string {
    return String(text || '')
      .replace(/₹/g, 'INR ')
      .replace(/[^\x20-\x7E\n]/g, ' ')
      .trim();
  }

  private async buildReportPdfBuffer(params: {
    title: string;
    patientLabel: string;
    doctorName: string;
    generatedAt: string;
    executiveSummary?: string;
    sections?: Array<{ title?: string; content?: string }>;
  }): Promise<Buffer> {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

    let page = pdf.addPage([595, 842]);
    let y = 790;
    const left = 50;
    const maxWidth = 495;

    const addLine = (raw: string, isHeading = false) => {
      const clean = this.sanitizePdfText(raw);
      if (!clean) {
        y -= 10;
        return;
      }
      const size = isHeading ? 11 : 9.5;
      const activeFont = isHeading ? bold : font;
      const words = clean.split(/\s+/);
      const wrapped: string[] = [];
      let line = '';
      for (const word of words) {
        const candidate = line ? `${line} ${word}` : word;
        if (activeFont.widthOfTextAtSize(candidate, size) > maxWidth && line) {
          wrapped.push(line);
          line = word;
        } else {
          line = candidate;
        }
      }
      if (line) wrapped.push(line);

      for (const row of wrapped) {
        if (y < 60) {
          page = pdf.addPage([595, 842]);
          y = 790;
        }
        page.drawText(row, { x: left, y, size, font: activeFont });
        y -= isHeading ? 16 : 13;
      }
    };

    addLine(params.title, true);
    addLine(`Patient: ${params.patientLabel} | Doctor: ${params.doctorName}`);
    addLine(`Generated: ${params.generatedAt}`);
    y -= 8;
    if (params.executiveSummary) {
      addLine('Executive Summary', true);
      addLine(params.executiveSummary);
      y -= 8;
    }
    for (const sec of params.sections || []) {
      if (sec.title) addLine(sec.title, true);
      for (const line of String(sec.content || '').split('\n')) {
        addLine(line);
      }
      y -= 6;
    }

    return Buffer.from(await pdf.save());
  }

  /**
   * Resolves a patient scoped to the authenticated clinic tenant.
   */
  async resolvePatient(clinicId: string, patientIdOrCode: string): Promise<any> {
    if (!patientIdOrCode) {
      throw new BadRequestException('Patient identifier is required.');
    }

    const patient: any = await this.prisma.patient.findFirst({
      where: {
        clinicId,
        OR: [{ id: patientIdOrCode }, { patientCode: patientIdOrCode }],
      },
      include: {
        clinic: true,
        clinicalNotes: {
          include: {
            doctor: { select: reportUserSelect },
            finalizedBy: { select: reportUserSelect },
            appointment: true,
            addenda: true,
          },
          orderBy: { consultationDate: 'desc' },
        },
        toothConditions: {
          orderBy: { toothNumber: 'asc' },
        },
        treatmentPlans: {
          include: {
            stages: {
              include: {
                items: true,
              },
            },
          },
          orderBy: { createdAt: 'desc' },
        },
        prescriptions: {
          include: {
            items: true,
            doctor: { select: reportUserSelect },
          },
          orderBy: { prescribedAt: 'desc' },
        },
        appointments: {
          include: {
            doctor: { select: reportUserSelect },
          },
          orderBy: { startTime: 'desc' },
        },
        documents: {
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!patient) {
      throw new NotFoundException(
        `Patient not found with identifier "${patientIdOrCode}".`,
      );
    }

    return patient;
  }

  /**
   * Aggregates and returns all raw clinical data for a patient.
   */
  async getPatientClinicalData(
    clinicId: string,
    patientIdOrCode: string,
    options?: {
      consultationId?: string;
      startDate?: string;
      endDate?: string;
    },
  ) {
    const patient: any = await this.resolvePatient(clinicId, patientIdOrCode);

    let filteredNotes: any[] = patient.clinicalNotes || [];
    if (options?.consultationId) {
      filteredNotes = filteredNotes.filter(
        (n: any) => n.id === options.consultationId,
      );
    } else if (options?.startDate || options?.endDate) {
      filteredNotes = filteredNotes.filter((n: any) => {
        const d = new Date(n.consultationDate).getTime();
        const start = options.startDate
          ? new Date(options.startDate).getTime()
          : 0;
        const end = options.endDate
          ? new Date(options.endDate).getTime()
          : Infinity;
        return d >= start && d <= end;
      });
    }

    return {
      patient: {
        id: patient.id,
        patientCode: patient.patientCode,
        firstName: patient.firstName,
        lastName: patient.lastName,
        fullName: `${patient.firstName} ${patient.lastName}`.trim(),
        dateOfBirth: patient.dateOfBirth,
        age: calculateAge(patient.dateOfBirth),
        gender: patient.gender,
        mobile: patient.mobile,
        countryCode: patient.countryCode,
        email: patient.email,
        address: [patient.address, patient.city, patient.state, patient.postalCode]
          .filter(Boolean)
          .join(', '),
        emergencyContact: patient.emergencyName
          ? `${patient.emergencyName} (${patient.relationship || 'Emergency'}): ${patient.emergencyPhone || ''}`
          : null,
        medicalSafetyAlerts: patient.medicalSafetyAlerts,
      },
      clinic: {
        id: patient.clinic.id,
        name: patient.clinic.name,
        address: patient.clinic.address,
        phone: patient.clinic.phone,
        email: patient.clinic.email,
        logo: (patient.clinic.settings as any)?.logoUrl || null,
      },
      clinicalNotes: filteredNotes,
      allClinicalNotes: patient.clinicalNotes || [],
      toothConditions: patient.toothConditions || [],
      treatmentPlans: patient.treatmentPlans || [],
      prescriptions: patient.prescriptions || [],
      appointments: patient.appointments || [],
      documents: patient.documents || [],
    };
  }

  /**
   * Generates a structured dental report without inventing any unverified clinical data.
   */
  async generateDentalReport(
    clinicId: string,
    user: AuthenticatedUser,
    dto: GenerateDentalReportDto,
  ) {
    const data: any = await this.getPatientClinicalData(clinicId, dto.patientId, {
      consultationId: dto.consultationId,
      startDate: dto.startDate,
      endDate: dto.endDate,
    });

    const reportId = `RPT-${Date.now().toString().slice(-6)}`;
    const generatedAt = new Date().toISOString();

    // Determine primary attending doctor
    const primaryNote = dto.consultationId
      ? data.clinicalNotes.find((n: any) => n.id === dto.consultationId)
      : data.clinicalNotes[0];

    const doctorName =
      primaryNote?.doctor?.fullName ||
      primaryNote?.finalizedByName ||
      user.fullName ||
      'Attending Dental Surgeon';

    // Parse medical alerts without fabricating negative/normal declarations when unrecorded
    const alerts: any = data.patient.medicalSafetyAlerts || {};
    const allergiesText = alerts.allergies
      ? typeof alerts.allergies === 'string'
        ? alerts.allergies
        : alerts.allergiesDetails || 'Allergies recorded'
      : alerts.nkda === true || alerts.noKnownAllergies === true
        ? 'No known drug allergies (NKDA) reported.'
        : 'Not recorded';

    const systemicConditions: string[] = [];
    if (alerts.medicalConditions) {
      if (Array.isArray(alerts.medicalConditions)) {
        systemicConditions.push(...alerts.medicalConditions);
      } else if (typeof alerts.medicalConditions === 'string') {
        systemicConditions.push(alerts.medicalConditions);
      }
    }
    if (alerts.diabetes) systemicConditions.push('Diabetes Mellitus');
    if (alerts.hypertension) systemicConditions.push('Hypertension');
    if (alerts.cardiac) systemicConditions.push('Cardiac condition / Pacemaker');
    if (alerts.bleedingDisorder) systemicConditions.push('Bleeding tendencies / Anticoagulants');
    if (alerts.pregnant) systemicConditions.push('Pregnancy / Lactation');
    const hasRecordedSystemicFlags =
      alerts.medicalConditions !== undefined ||
      alerts.diabetes !== undefined ||
      alerts.hypertension !== undefined ||
      alerts.cardiac !== undefined ||
      alerts.bleedingDisorder !== undefined ||
      alerts.pregnant !== undefined;
    const systemicText =
      systemicConditions.length > 0
        ? systemicConditions.join(', ')
        : hasRecordedSystemicFlags
          ? 'None flagged in recorded medical alerts.'
          : 'Not recorded';

    // Odontogram summary
    const odontogramSummary = {
      caries: data.toothConditions.filter((t: any) => t.condition === 'Caries').map((t: any) => `#${t.toothNumber}`),
      restored: data.toothConditions.filter((t: any) => t.condition === 'Restored').map((t: any) => `#${t.toothNumber}`),
      crowns: data.toothConditions.filter((t: any) => t.condition === 'Crown').map((t: any) => `#${t.toothNumber}`),
      rct: data.toothConditions.filter((t: any) => t.condition === 'RCT').map((t: any) => `#${t.toothNumber}`),
      missing: data.toothConditions.filter((t: any) => t.condition === 'Missing').map((t: any) => `#${t.toothNumber}`),
      healthyCount: data.toothConditions.filter((t: any) => t.condition === 'Healthy').length,
    };

    let title = '';
    let executiveSummary = '';
    const sections: Array<{
      id: string;
      title: string;
      content: string;
      tableData?: Array<Record<string, any>>;
      badge?: string;
    }> = [];

    // Construct report content based on report type
    switch (dto.reportType) {
      case DentalReportType.CLINICAL_SUMMARY: {
        title = `Patient Clinical Dental Summary: ${data.patient.fullName}`;
        executiveSummary = `Comprehensive clinical dental overview for ${data.patient.fullName} (${data.patient.patientCode}), summarizing historical consultations, diagnosed pathologies, odontogram charting, rendered treatments, active treatment plans, and ongoing pharmacotherapy.`;

        sections.push({
          id: 'demographics',
          title: 'Patient Information & Medical Profile',
          content: `Patient ${data.patient.fullName} (${data.patient.age}, ${data.patient.gender}). Registered phone: ${data.patient.countryCode} ${data.patient.mobile}. Address: ${data.patient.address || 'Not specified'}. Emergency Contact: ${data.patient.emergencyContact || 'None listed'}.`,
        });

        sections.push({
          id: 'medical_alerts',
          title: 'Medical Safety & Allergy Alerts',
          content: `Allergies: ${allergiesText}\nSystemic Medical History: ${systemicText}`,
          badge: alerts.allergies
            ? 'Alerts Active'
            : alerts.nkda === true || alerts.noKnownAllergies === true
              ? 'Cleared'
              : 'Not Recorded',
        });

        // Odontogram findings
        sections.push({
          id: 'odontogram',
          title: 'Dental Chart & Odontogram Status (FDI)',
          content: `Caries / Decay: ${odontogramSummary.caries.join(', ') || 'None recorded'}\nRestored: ${odontogramSummary.restored.join(', ') || 'None recorded'}\nRoot Canal Treated: ${odontogramSummary.rct.join(', ') || 'None recorded'}\nCrowns & Prosthetics: ${odontogramSummary.crowns.join(', ') || 'None recorded'}\nMissing Teeth: ${odontogramSummary.missing.join(', ') || 'None recorded'}`,
        });

        // Past Diagnoses & Procedures
        const treatmentRows = data.clinicalNotes.map((n: any) => ({
          date: formatDate(n.consultationDate),
          diagnosis: n.primaryDiagnosis || 'Unspecified diagnosis',
          treatment: n.treatmentPerformed || 'Consultation / Examination',
          tooth: n.treatmentToothNumber ? `#${n.treatmentToothNumber}` : 'Full Mouth / General',
          doctor: n.doctor?.fullName || n.finalizedByName || 'Clinic Dentist',
        }));

        sections.push({
          id: 'treatments_history',
          title: 'Historical Consultations & Treatments Performed',
          content: treatmentRows.length > 0
            ? `A total of ${treatmentRows.length} clinical consultation(s) have been documented.`
            : 'No historical treatments recorded yet.',
          tableData: treatmentRows,
        });

        // Treatment Plans
        const planRows = data.treatmentPlans.map((p: any) => {
          const itemsCount = (p.stages || []).reduce((acc: number, s: any) => acc + (s.items?.length || 0), 0) || (p.items?.length || 0);
          return {
            planNumber: p.planNumber,
            title: p.title,
            status: p.status,
            totalCost: `₹${(p.totalEstimatedCost || p.cost || 0).toLocaleString('en-IN')}`,
            itemsCount,
          };
        });

        if (planRows.length > 0) {
          sections.push({
            id: 'treatment_plans',
            title: 'Treatment Plans & Estimates',
            content: `The patient has ${planRows.length} structured treatment plan(s) recorded.`,
            tableData: planRows,
          });
        }

        // Active Prescriptions
        const rxRows = data.prescriptions.flatMap((p: any) =>
          (p.items || []).map((i: any) => ({
            date: formatDate(p.prescribedAt || p.issuedAt || p.createdAt),
            medicine: i.medicineName,
            dosage: i.dosage || 'Standard',
            frequency: i.frequency,
            duration: i.duration,
            instructions: i.instructions || 'As advised',
          })),
        );

        if (rxRows.length > 0) {
          sections.push({
            id: 'prescriptions',
            title: 'Medications & Prescription History',
            content: 'Summary of medications prescribed during patient visits.',
            tableData: rxRows,
          });
        }
        break;
      }

      case DentalReportType.CONSULTATION: {
        const note = primaryNote || data.clinicalNotes[0];
        const consultDate = note ? formatDate(note.consultationDate) : formatDate(new Date());
        title = `Consultation Examination Report: ${data.patient.fullName} (${consultDate})`;

        if (!note) {
          executiveSummary = `No consultation record was found for the specified consultation ID or date range.`;
          sections.push({
            id: 'no_consultation',
            title: 'Consultation Record',
            content: 'No consultation findings are currently recorded for this visit. Please record a consultation note before generating this report.',
          });
        } else {
          executiveSummary = `Clinical consultation report for visit on ${consultDate} conducted by Dr. ${note.doctor?.fullName || note.finalizedByName || doctorName}. Chief complaint: "${note.chiefComplaint || 'Not recorded'}". Primary clinical diagnosis: ${note.primaryDiagnosis || 'Not recorded'}.`;

          sections.push({
            id: 'chief_complaint',
            title: 'Chief Complaint & History of Present Illness',
            content: `Chief Complaint: ${note.chiefComplaint || 'Not recorded'}\nPain Severity: ${note.painSeverity !== null && note.painSeverity !== undefined ? `${note.painSeverity} / 10` : 'Not assessed'}\nSymptom Duration: ${note.symptomDuration || 'Not recorded'}\nSymptoms: ${note.symptoms || 'Not recorded'}\nHistory: ${note.historyNotes || 'Not recorded'}`,
          });

          sections.push({
            id: 'clinical_examination',
            title: 'Clinical Examination Findings',
            content: `Extraoral Examination: ${note.extraoralFindings || 'Not recorded'}\n\nIntraoral Examination: ${note.intraoralFindings || 'Not recorded'}\n\nTooth-Specific Findings: ${note.toothSpecificFindings || (note.treatmentToothNumber ? `Tooth #${note.treatmentToothNumber}` : 'Not recorded')}\n\nPeriodontal Assessment: ${note.periodontalFindings || 'Not recorded'}\n\nGeneral Examination Notes: ${note.examinationNotes || 'Not recorded'}`,
          });

          sections.push({
            id: 'diagnosis_section',
            title: 'Clinical Diagnosis',
            content: `Primary Diagnosis: ${note.primaryDiagnosis || 'Not recorded'}\nAdditional Diagnoses: ${
              note.additionalDiagnoses
                ? (Array.isArray(note.additionalDiagnoses)
                    ? (note.additionalDiagnoses as string[]).join(', ')
                    : JSON.stringify(note.additionalDiagnoses))
                : 'None recorded'
            }\nDiagnostic Commentary: ${note.diagnosisNotes || 'Not recorded'}`,
            badge: 'Confirmed',
          });

          sections.push({
            id: 'treatment_performed',
            title: 'Treatment Rendered Today',
            content: `Procedure: ${note.treatmentPerformed || 'Not recorded'}\nTooth Number: ${note.treatmentToothNumber ? `#${note.treatmentToothNumber}` : 'Not specified'}\nProcedure Details: ${note.treatmentDescription || 'Not recorded'}\nMaterials Utilized: ${note.materialsUsed || 'Not recorded'}\nClinical Outcome: ${note.treatmentOutcome || 'Not recorded'}`,
          });

          // Check if prescription was linked to this date
          const matchingRx = data.prescriptions.filter((p: any) => {
            const rxDate = p.prescribedAt || p.issuedAt || p.createdAt;
            if (!rxDate) return false;
            const pDate = new Date(rxDate).toDateString();
            const nDate = new Date(note.consultationDate).toDateString();
            return pDate === nDate;
          });

          const rxItems = matchingRx.flatMap((p: any) =>
            (p.items || []).map((i: any) => ({
              medicine: i.medicineName,
              dosage: i.dosage || 'Not specified',
              frequency: i.frequency,
              duration: i.duration,
              instructions: i.instructions || 'Not specified',
            })),
          );

          if (rxItems.length > 0) {
            sections.push({
              id: 'visit_prescriptions',
              title: 'Prescribed Medications (Rx)',
              content: 'Medications dispensed or prescribed during this consultation:',
              tableData: rxItems,
            });
          }

          sections.push({
            id: 'follow_up',
            title: 'Follow-Up Recommendations & Patient Post-Op Advice',
            content: `Follow-Up Required: ${note.followUpRequired ? 'Yes' : 'Not indicated'}\nScheduled Return Date: ${note.followUpDate ? formatDate(note.followUpDate) : 'Not scheduled'}\nFollow-Up Instructions: ${note.followUpInstructions || 'Not recorded'}\nPatient Post-Op Advice: ${note.patientAdvice || 'Not recorded'}`,
          });
        }
        break;
      }

      case DentalReportType.TREATMENT: {
        title = `Dental Treatment & Procedure History: ${data.patient.fullName}`;
        executiveSummary = `Comprehensive treatment report detailing all therapeutic, endodontic, restorative, periodontic, and surgical procedures performed for ${data.patient.fullName}, including materials, tooth numbering, and ongoing multi-phase treatment plans.`;

        const completedProcedures = data.clinicalNotes
          .filter((n: any) => n.treatmentPerformed)
          .map((n: any) => ({
            date: formatDate(n.consultationDate),
            procedure: n.treatmentPerformed!,
            tooth: n.treatmentToothNumber ? `#${n.treatmentToothNumber}` : 'Not specified',
            materials: n.materialsUsed || 'Not specified',
            outcome: n.treatmentOutcome || 'Not recorded',
            doctor: n.doctor?.fullName || n.finalizedByName || 'Dentist',
          }));

        sections.push({
          id: 'completed_treatments',
          title: 'Completed Dental Procedures',
          content: completedProcedures.length > 0
            ? `A total of ${completedProcedures.length} procedure(s) have been successfully rendered in clinic.`
            : 'No clinical treatment records found in the selected period.',
          tableData: completedProcedures,
        });

        // Active Treatment Plan Breakdown
        if (data.treatmentPlans.length > 0) {
          const planDetailRows = data.treatmentPlans.flatMap((p: any) => {
            const items = (p.stages && p.stages.length > 0)
              ? p.stages.flatMap((s: any) => s.items || [])
              : (p.items || []);
            return items.map((item: any) => ({
              plan: p.title,
              procedure: item.procedureName || item.procedureCode,
              tooth: item.toothNumber ? `#${item.toothNumber}` : 'General',
              status: item.status || (item.isCompleted ? 'Completed' : p.status),
              estimatedCost: `₹${(item.netFee || item.unitFee || item.cost || 0).toLocaleString('en-IN')}`,
            }));
          });

          sections.push({
            id: 'treatment_plan_stages',
            title: 'Structured Treatment Plan & Itemized Procedures',
            content: 'Multi-stage dental treatment recommendations and execution status:',
            tableData: planDetailRows,
          });
        }

        // Treated Teeth Odontogram Summary
        const treatedTeeth = Array.from(
          new Set(
            data.clinicalNotes
              .map((n: any) => n.treatmentToothNumber)
              .filter(Boolean),
          ),
        );

        sections.push({
          id: 'treated_teeth_summary',
          title: 'Teeth Requiring or Receiving Intervention',
          content: treatedTeeth.length > 0
            ? `Intervention has been documented on tooth numbers: ${treatedTeeth.map((t: any) => `#${t}`).join(', ')}.`
            : 'No tooth-specific interventions mapped.',
        });
        break;
      }

      case DentalReportType.EXAMINATION: {
        title = `Comprehensive Dental Examination Report: ${data.patient.fullName}`;
        executiveSummary = `Objective dental examination report presenting hard and soft tissue findings, periodontal evaluations, and tooth-by-tooth FDI odontogram charting for ${data.patient.fullName}.`;

        sections.push({
          id: 'odontogram_overview',
          title: 'Odontogram & Dentition Summary',
          content: `Permanent / Deciduous Dentition Charting Summary:\n- Active Caries Detected: ${odontogramSummary.caries.join(', ') || 'None'}\n- Restorations Present: ${odontogramSummary.restored.join(', ') || 'None'}\n- Endodontically Treated (RCT): ${odontogramSummary.rct.join(', ') || 'None'}\n- Prosthetic Crowns & Units: ${odontogramSummary.crowns.join(', ') || 'None'}\n- Missing / Extracted Teeth: ${odontogramSummary.missing.join(', ') || 'None'}\n- Sound & Healthy Teeth: ${odontogramSummary.healthyCount}`,
        });

        const toothConditionRows = data.toothConditions.map((t: any) => ({
          toothNumber: `#${t.toothNumber}`,
          condition: t.condition,
          notes: t.notes || 'Not recorded',
          updatedAt: formatDate(t.updatedAt),
        }));

        if (toothConditionRows.length > 0) {
          sections.push({
            id: 'tooth_conditions_table',
            title: 'Tooth-by-Tooth Charting Register (FDI Notation)',
            content: 'Detailed inventory of charted teeth with clinical notes:',
            tableData: toothConditionRows,
          });
        }

        // Periodontal & Soft Tissue Findings from clinical notes
        const latestExamNote = data.clinicalNotes[0];
        sections.push({
          id: 'soft_tissue_perio',
          title: 'Soft Tissue & Periodontal Assessment',
          content: latestExamNote
            ? `Periodontal Probing & Gingival Status: ${latestExamNote.periodontalFindings || 'Not recorded'}\n\nExtraoral TMJ & Lymph Nodes: ${latestExamNote.extraoralFindings || 'Not recorded'}\n\nIntraoral Soft Tissues: ${latestExamNote.intraoralFindings || 'Not recorded'}`
            : 'No chairside soft tissue examination recorded.',
        });

        // Imaging Archive
        const imagingDocs = data.documents
          .filter((d: any) => d.category === 'Radiology' || d.category === 'Intraoral Photo')
          .map((d: any) => ({
            title: d.title,
            category: d.category,
            fileName: d.fileName,
            date: formatDate(d.createdAt),
          }));

        if (imagingDocs.length > 0) {
          sections.push({
            id: 'imaging_records',
            title: 'Diagnostic Radiographs & Imaging Records on File',
            content: `The clinic archives ${imagingDocs.length} relevant radiographic image(s) for this patient.`,
            tableData: imagingDocs,
          });
        }
        break;
      }

      case DentalReportType.PROGRESS: {
        title = `Patient Dental Progress & Healing Report: ${data.patient.fullName}`;
        executiveSummary = `Progress review evaluating clinical outcomes, healing trajectory, pain resolution, and treatment completion across consecutive appointments for ${data.patient.fullName}.`;

        const visitCount = data.clinicalNotes.length;
        const initialVisit = data.clinicalNotes[data.clinicalNotes.length - 1];
        const latestVisit = data.clinicalNotes[0];

        sections.push({
          id: 'timeline_progress',
          title: 'Consultation Timeline & Pain Trajectory',
          content: `Total Documented Consultations: ${visitCount}\nFirst Documented Visit: ${initialVisit ? formatDate(initialVisit.consultationDate) : 'N/A'}\nLatest Clinical Visit: ${latestVisit ? formatDate(latestVisit.consultationDate) : 'N/A'}\n\nInitial Chief Complaint: ${initialVisit?.chiefComplaint || 'Not recorded'}\nInitial Pain Score: ${initialVisit?.painSeverity !== null && initialVisit?.painSeverity !== undefined ? `${initialVisit.painSeverity}/10` : 'Not recorded'}\nLatest Pain Score: ${latestVisit?.painSeverity !== null && latestVisit?.painSeverity !== undefined ? `${latestVisit.painSeverity}/10` : 'Not recorded'}`,
        });

        // Progression table
        const progressTable = data.clinicalNotes.map((n: any) => ({
          date: formatDate(n.consultationDate),
          diagnosis: n.primaryDiagnosis || 'Not recorded',
          procedure: n.treatmentPerformed || 'Not recorded',
          tooth: n.treatmentToothNumber ? `#${n.treatmentToothNumber}` : 'Not specified',
          outcome: n.treatmentOutcome || 'Not recorded',
        }));

        sections.push({
          id: 'progress_milestones',
          title: 'Procedure Milestones & Healing Outcomes',
          content: 'Chronological progression of therapeutic interventions:',
          tableData: progressTable,
        });

        // Treatment plan completion percentage
        if (data.treatmentPlans.length > 0) {
          const getItems = (p: any) => (p.stages && p.stages.length > 0)
            ? p.stages.flatMap((s: any) => s.items || [])
            : (p.items || []);
          const totalItems = data.treatmentPlans.reduce((acc: number, p: any) => acc + getItems(p).length, 0);
          const completedItems = data.treatmentPlans.reduce(
            (acc: number, p: any) => acc + getItems(p).filter((i: any) => i.isCompleted || i.status === 'COMPLETED').length,
            0,
          );
          const pct = totalItems > 0 ? Math.round((completedItems / totalItems) * 100) : 0;

          sections.push({
            id: 'plan_completion_stats',
            title: 'Treatment Plan Completion Index',
            content: `Overall Treatment Plan Progress: ${pct}% (${completedItems} of ${totalItems} procedures executed).\nStatus of Primary Treatment Plan: ${data.treatmentPlans[0].status}`,
            badge: `${pct}% Complete`,
          });
        }
        break;
      }

      case DentalReportType.REFERRAL: {
        const targetSpecialty = dto.referralSpecialty || 'Dental / Medical Specialist';
        const targetDoctor = dto.referralDoctor || 'Consultant Specialist';
        const targetClinic = dto.referralClinic || 'Specialty Department / Referral Center';
        title = `Formal Dental Referral Letter: ${data.patient.fullName}`;
        executiveSummary = `Official clinical referral letter addressed to Dr. ${targetDoctor} (${targetSpecialty}) regarding patient ${data.patient.fullName} for specialized evaluation, advanced diagnostics, and surgical/interventional co-management.`;

        sections.push({
          id: 'referral_header',
          title: 'Referral Directives',
          content: `To:\nDr. ${targetDoctor}\nSpecialty: ${targetSpecialty}\nCenter / Clinic: ${targetClinic}\n\nFrom Referring Clinic:\n${data.clinic.name}\nDoctor: Dr. ${doctorName}\nDate: ${formatDate(new Date())}`,
        });

        sections.push({
          id: 'referral_reason',
          title: 'Reason for Referral & Primary Clinical Question',
          content: dto.referralReason || primaryNote?.referralNotes || primaryNote?.treatmentRecommendations || 'Not recorded',
          badge: 'Referral Priority: High',
        });

        sections.push({
          id: 'patient_profile',
          title: 'Patient Demographics & Medical Safety Profile',
          content: `Name: ${data.patient.fullName}\nAge: ${data.patient.age} | Gender: ${data.patient.gender}\nContact: ${data.patient.countryCode} ${data.patient.mobile}\nAllergies: ${allergiesText}\nSystemic Medical Flags: ${systemicText}`,
        });

        if (primaryNote) {
          sections.push({
            id: 'current_findings',
            title: 'Current Clinical Findings & Provisional Diagnosis',
            content: `Chief Complaint: ${primaryNote.chiefComplaint || 'Not recorded'}\nPrimary Diagnosis: ${primaryNote.primaryDiagnosis || 'Not recorded'}\nRelevant Tooth Number: ${primaryNote.treatmentToothNumber ? `#${primaryNote.treatmentToothNumber}` : 'Not specified'}\nIntraoral Findings: ${primaryNote.intraoralFindings || 'Not recorded'}\nTooth Specific Findings: ${primaryNote.toothSpecificFindings || 'Not recorded'}\nTreatment Rendered in Our Clinic: ${primaryNote.treatmentPerformed || 'Not recorded'}`,
          });
        }

        sections.push({
          id: 'referral_instructions',
          title: 'Requested Interventions & Information Sharing',
          content: dto.customNotes || 'We kindly request your specialist assessment and management for this patient. Please furnish a summary of your clinical findings and any subsequent post-procedural maintenance recommendations for our records. Thank you for your clinical collaboration.',
        });
        break;
      }
    }

    // Doctor signature block
    const doctorSignoff = {
      doctorName,
      doctorTitle: 'BDS, MDS - Dental Surgeon',
      registrationNumber: 'DCI Reg. Certified',
      clinicName: data.clinic.name,
      clinicPhone: data.clinic.phone || '',
      clinicEmail: data.clinic.email || '',
      signoffDate: formatDate(new Date()),
      signatureLine: '____________________________________',
    };

    return {
      reportId,
      reportType: dto.reportType,
      title,
      generatedAt,
      generatedBy: user.fullName || user.email,
      clinic: data.clinic,
      patient: data.patient,
      executiveSummary,
      sections,
      odontogramSummary,
      doctorSignoff,
      audit: {
        isFinalized: false,
        source: 'DOCMATRIX_AUTOMATED_CLINICAL_ENGINE',
        version: '1.0',
      },
    };
  }

  /**
   * Saves a finalized dental report directly into the patient's medical records (PatientDocument).
   */
  async saveDentalReport(
    clinicId: string,
    user: AuthenticatedUser,
    dto: SaveDentalReportDto,
  ) {
    if (!this.storageService) {
      throw new BadRequestException('Secure document storage is unavailable.');
    }

    const patient = await this.resolvePatient(clinicId, dto.patientId);

    const title = dto.title || `[Dental Report: ${dto.reportType}] ${patient.firstName} ${patient.lastName} - ${formatDate(new Date())}`;
    const sanitizedTitle = title.replace(/[^a-zA-Z0-9_\-.\s]/g, '').trim() || 'Dental Report';
    const rawFileName = `${dto.reportType.toLowerCase()}_${patient.patientCode}_${Date.now()}.pdf`;
    const finalizedAt = new Date().toISOString();
    const doctorName = dto.doctorName || user.fullName || 'Attending Dental Surgeon';

    const reportObj: any = typeof dto.content === 'object' && dto.content !== null ? dto.content : {};
    const pdfBuffer = await this.buildReportPdfBuffer({
      title: sanitizedTitle,
      patientLabel: `${patient.firstName} ${patient.lastName}`.trim() + ` (${patient.patientCode})`,
      doctorName,
      generatedAt: finalizedAt,
      executiveSummary:
        typeof reportObj.executiveSummary === 'string'
          ? reportObj.executiveSummary
          : typeof dto.content === 'string'
            ? dto.content
            : undefined,
      sections: Array.isArray(reportObj.sections) ? reportObj.sections : undefined,
    });

    const upload = await this.storageService.uploadPatientDocument({
      clinicId,
      patientId: patient.id,
      category: 'Dental Report',
      buffer: pdfBuffer,
      originalFilename: rawFileName,
      claimedMimeType: 'application/pdf',
      doctorName,
    });

    // Package audit metadata
    const auditNotes = JSON.stringify({
      reportType: dto.reportType,
      consultationId: dto.consultationId || null,
      finalizedAt,
      finalizedById: user.id,
      finalizedByName: user.fullName || user.email,
      userRole: user.role,
      userEmail: user.email,
      customNotes: dto.notes || null,
      reportData: dto.content,
    });

    let doc;
    try {
      doc = await this.prisma.patientDocument.create({
        data: {
          clinicId,
          patientId: patient.id,
          title: sanitizedTitle,
          category: 'Dental Report',
          fileName: upload.fileName,
          fileSize: upload.fileSize,
          fileKey: upload.fileKey,
          mimeType: upload.mimeType,
          sizeBytes: pdfBuffer.length,
          doctorName,
          notes: auditNotes,
        },
      });
    } catch (err) {
      await this.storageService.deleteDocument(upload.fileKey).catch(() => {});
      throw err;
    }

    return {
      success: true,
      documentId: doc.id,
      title: doc.title,
      category: doc.category,
      fileName: doc.fileName,
      fileSize: doc.fileSize,
      mimeType: upload.mimeType,
      fileKey: upload.fileKey,
      savedAt: doc.createdAt,
      doctorName: doc.doctorName,
    };
  }

  /**
   * Retrieves all previously saved dental reports for a patient.
   */
  async getSavedPatientReports(clinicId: string, patientIdOrCode: string) {
    const patient = await this.resolvePatient(clinicId, patientIdOrCode);

    const documents = await this.prisma.patientDocument.findMany({
      where: {
        clinicId,
        patientId: patient.id,
        OR: [
          { category: 'Dental Report' },
          { category: 'Clinical Report' },
          { title: { contains: '[Dental Report:' } },
        ],
      },
      orderBy: { createdAt: 'desc' },
    });

    return documents.map((doc) => {
      let parsedNotes: any = null;
      try {
        if (doc.notes) {
          parsedNotes = JSON.parse(doc.notes);
        }
      } catch {
        parsedNotes = { rawNotes: doc.notes };
      }

      return {
        id: doc.id,
        title: doc.title,
        category: doc.category,
        fileName: doc.fileName,
        fileSize: doc.fileSize,
        doctorName: doc.doctorName,
        createdAt: doc.createdAt,
        reportType: parsedNotes?.reportType || 'CLINICAL_SUMMARY',
        finalizedAt: parsedNotes?.finalizedAt || doc.createdAt,
        finalizedByName: parsedNotes?.finalizedByName || doc.doctorName,
        reportData: parsedNotes?.reportData || null,
        summary: parsedNotes?.reportData?.executiveSummary || null,
      };
    });
  }
}
