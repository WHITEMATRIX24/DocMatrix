import React, { useCallback, useEffect, useState } from 'react';
import { Save, RefreshCw, CheckCircle2, AlertCircle } from 'lucide-react';
import { abdmApi, type AbdmFacilitySettings } from '@/services/abdmApi';
import { browserSessionStorage } from '@/services/browserStorage';
import { validateBridgeId, validateHfrId, validateHipId } from './abdmIds';

interface FormState { hfrFacilityId: string; hipId: string; bridgeId: string }

const EMPTY: FormState = { hfrFacilityId: '', hipId: '', bridgeId: '' };

const toForm = (s: AbdmFacilitySettings | null): FormState =>
  s ? { hfrFacilityId: s.hfrFacilityId ?? '', hipId: s.hipId ?? '', bridgeId: s.bridgeId ?? '' } : EMPTY;

const labelStyle: React.CSSProperties = { display: 'block', fontSize: '13px', fontWeight: 600, marginBottom: '6px', color: 'var(--text-strong, #334155)' };
const inputStyle: React.CSSProperties = { width: '100%', padding: '9px 12px', border: '1px solid var(--line-strong, #cbd5e1)', borderRadius: '6px', fontSize: '14px', boxSizing: 'border-box', background: 'var(--surface-sunken, #f8fafc)', color: 'var(--text-strong, #0f172a)' };
const errorTextStyle: React.CSSProperties = { color: 'var(--tone-red, #b91c1c)', fontSize: '12px', marginTop: '4px' };

export function describeSaveError(err: any): string {
  if (err?.status === 403) return 'Only a clinic administrator can change ABDM settings.';
  if (err?.status === 409) return 'That HIP ID cannot be used. Check it and try again, or contact support.';
  return err?.message || 'Could not save ABDM settings.';
}

const DEMO_KEY = 'docmatrix-demo-abdm-facility';

/** Demo sessions never call the backend; values live in session storage only. */
const demoApi = {
  async getFacility(): Promise<AbdmFacilitySettings> {
    try {
      const raw = browserSessionStorage.getItem(DEMO_KEY);
      if (raw) return JSON.parse(raw);
    } catch { /* fall through to empty */ }
    return { configured: false, hfrFacilityId: null, hipId: null, bridgeId: null, registeredAt: null };
  },
  async saveFacility(input: { hfrFacilityId: string; hipId: string; bridgeId?: string | null }): Promise<AbdmFacilitySettings> {
    const saved = { configured: true, hfrFacilityId: input.hfrFacilityId, hipId: input.hipId, bridgeId: input.bridgeId ?? null, registeredAt: null };
    browserSessionStorage.setItem(DEMO_KEY, JSON.stringify(saved));
    return saved;
  },
};

export default function AbdmFacilitySection({ demo = false }: { demo?: boolean }) {
  const api = demo ? demoApi : abdmApi;
  const [saved, setSaved] = useState<FormState>(EMPTY);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [touched, setTouched] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await api.getFacility();
      const f = toForm(data);
      setSaved(f);
      setForm(f);
    } catch (err: any) {
      setLoadError(err?.status === 403 ? 'You do not have permission to view ABDM settings.' : (err?.message || 'Could not load ABDM settings.'));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => { void load(); }, [load]);

  const errors = {
    hfrFacilityId: validateHfrId(form.hfrFacilityId),
    hipId: validateHipId(form.hipId),
    bridgeId: validateBridgeId(form.bridgeId),
  };
  const hasErrors = Object.values(errors).some(Boolean);
  const dirty = (Object.keys(form) as (keyof FormState)[]).some((k) => form[k].trim() !== saved[k]);

  const set = (key: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setForm((prev) => ({ ...prev, [key]: e.target.value }));
    setFeedback(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (hasErrors) return;
    setSaving(true);
    setFeedback(null);
    try {
      const result = await api.saveFacility({
        hfrFacilityId: form.hfrFacilityId.trim(),
        hipId: form.hipId.trim(),
        bridgeId: form.bridgeId.trim() || null,
      });
      const f = toForm(result);
      setSaved(f);
      setForm(f);
      setTouched(false);
      setFeedback({ type: 'success', message: 'ABDM facility identifiers saved.' });
    } catch (err: any) {
      setFeedback({ type: 'error', message: describeSaveError(err) });
    } finally {
      setSaving(false);
    }
  };

  const field = (key: keyof FormState, label: string, hint: string, required: boolean) => (
    <div>
      <label htmlFor={`abdm-${key}`} style={labelStyle}>{label}{required ? ' *' : ' (optional)'}</label>
      <input
        id={`abdm-${key}`}
        value={form[key]}
        onChange={set(key)}
        disabled={saving}
        style={inputStyle}
        autoComplete="off"
        aria-invalid={touched && !!errors[key]}
      />
      <div style={{ fontSize: '12px', color: 'var(--text-muted, #64748b)', marginTop: '4px' }}>{hint}</div>
      {touched && errors[key] && <div role="alert" style={errorTextStyle}>{errors[key]}</div>}
    </div>
  );

  return (
    <section aria-label="ABDM facility settings" style={{ marginTop: '24px', padding: '24px', background: 'var(--surface-raised, #ffffff)', border: '1px solid var(--line, #e2e8f0)', borderRadius: '12px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
        <h2 style={{ fontSize: '16px', fontWeight: 700, margin: 0, color: 'var(--text-strong, #0f172a)' }}>ABDM facility identifiers</h2>
        <span style={{ fontSize: '11px', fontWeight: 700, padding: '3px 8px', borderRadius: '999px', background: 'var(--surface-sunken, #f1f5f9)', color: 'var(--text, #475569)', border: '1px solid var(--line-strong, #cbd5e1)' }}>
          Not yet connected to ABDM
        </span>
      </div>
      {demo && (
        <p style={{ fontSize: '12px', color: 'var(--text-muted, #64748b)', margin: '6px 0 0' }}>Demo mode: values are kept in this browser tab only.</p>
      )}
      <p style={{ fontSize: '13px', color: 'var(--text, #475569)', margin: '6px 0 16px' }}>
        DocMatrix is not yet connected to ABDM. These identifiers are only stored for the upcoming integration; saving them does not register or certify your clinic.
      </p>

      {loading ? (
        <p style={{ color: 'var(--text, #475569)' }}>Loading ABDM settings…</p>
      ) : loadError ? (
        <div role="alert" style={{ color: '#b91c1c', fontSize: '14px' }}>
          {loadError}{' '}
          <button type="button" onClick={() => void load()} style={{ marginLeft: '8px' }}>Retry</button>
        </div>
      ) : (
        <form onSubmit={handleSave} noValidate>
          {feedback && (
            <div role={feedback.type === 'error' ? 'alert' : 'status'} style={{ display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '12px', fontSize: '14px', color: feedback.type === 'success' ? 'var(--tone-green, #047857)' : 'var(--tone-red, #b91c1c)' }}>
              {feedback.type === 'success' ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
              {feedback.message}
            </div>
          )}
          <div style={{ display: 'grid', gap: '16px', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
            {field('hfrFacilityId', 'HFR facility ID', 'Your Health Facility Registry ID.', true)}
            {field('hipId', 'HIP ID', 'Health Information Provider ID for this clinic.', true)}
            {field('bridgeId', 'Bridge ID', 'Only if your gateway bridge uses a separate ID.', false)}
          </div>
          <div style={{ display: 'flex', gap: '12px', marginTop: '16px' }}>
            <button
              type="submit"
              disabled={saving || !dirty}
              style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '9px 18px', background: 'var(--teal-primary, #008891)', color: '#fff', border: 'none', borderRadius: '6px', fontWeight: 600, cursor: saving || !dirty ? 'not-allowed' : 'pointer', opacity: saving || !dirty ? 0.6 : 1 }}
            >
              {saving ? <RefreshCw size={16} className="animate-spin" /> : <Save size={16} />}
              {saving ? 'Saving...' : 'Save ABDM settings'}
            </button>
            <button
              type="button"
              disabled={saving || !dirty}
              onClick={() => { setForm(saved); setTouched(false); setFeedback(null); }}
              style={{ padding: '9px 18px', background: 'var(--surface-sunken, #f8fafc)', color: 'var(--text-strong, #334155)', border: '1px solid var(--line-strong, #cbd5e1)', borderRadius: '6px', cursor: 'pointer' }}
            >
              Discard
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
