import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useClinicData, fetchClinicalNoteById, ClinicalNoteRecord } from '../../services/clinicStore';
import { ClinicalNoteModal } from '../../components/clinical/ClinicalNoteModal';
import './clinicalNotes.css';

export const RecordConsultationPage: React.FC = () => {
  const navigate = useNavigate();
  const { id } = useParams<{ id?: string }>();
  const [searchParams] = useSearchParams();
  const { clinicalNotes = [] } = useClinicData();

  const patientIdParam = searchParams.get('patientId') || undefined;
  const appointmentIdParam = searchParams.get('appointmentId') || undefined;

  const cachedNote = useMemo(() => {
    if (!id) return null;
    return clinicalNotes.find((n) => n.id === id) || null;
  }, [id, clinicalNotes]);

  const [fetchedNote, setFetchedNote] = useState<ClinicalNoteRecord | null>(null);
  const [loadingNote, setLoadingNote] = useState<boolean>(Boolean(id && !cachedNote));

  useEffect(() => {
    let active = true;
    if (!id || cachedNote) {
      setLoadingNote(false);
      return;
    }
    setLoadingNote(true);
    fetchClinicalNoteById(id)
      .then((res) => {
        if (active && res) setFetchedNote(res);
      })
      .catch(() => null)
      .finally(() => {
        if (active) setLoadingNote(false);
      });
    return () => {
      active = false;
    };
  }, [id, cachedNote]);

  const initialNote = cachedNote || fetchedNote;

  const handleClose = () => {
    if (patientIdParam) {
      navigate(`/patients/${patientIdParam}/notes`);
    } else {
      navigate('/clinical/notes');
    }
  };

  const handleSaved = (savedNote: ClinicalNoteRecord) => {
    if (patientIdParam) {
      navigate(`/patients/${patientIdParam}/notes`, { state: { savedNoteId: savedNote.id } });
    } else {
      navigate('/clinical/notes', { state: { savedNoteId: savedNote.id } });
    }
  };

  if (id && loadingNote && !initialNote) {
    return (
      <div className="cn-workspace" style={{ padding: '32px', textAlign: 'center', color: 'var(--text-muted, #64748b)' }}>
        Loading clinical note...
      </div>
    );
  }

  return (
    <ClinicalNoteModal
      key={initialNote?.id || id || 'new'}
      isPage
      initialNote={initialNote}
      defaultPatientId={patientIdParam}
      defaultAppointmentId={appointmentIdParam}
      onClose={handleClose}
      onSaved={handleSaved}
    />
  );
};

export default RecordConsultationPage;
