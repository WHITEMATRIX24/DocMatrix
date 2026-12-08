import React, { useState, useEffect } from 'react'
import { ShieldCheck, Check, Zap, Sparkles, Calendar, CreditCard, AlertCircle } from 'lucide-react'
import { apiClient } from '@/services/apiClient'

interface PlanFeature {
  featureKey: string
  name: string
  included: boolean
  limitValue?: number
}

interface Plan {
  id: string
  name: string
  slug: string
  description?: string
  tier: string
  monthlyPriceInr: number
  annualPriceInr: number
  maxDoctors: number
  maxChairs: number
  planFeatures?: PlanFeature[]
}

interface Subscription {
  id: string
  status: string
  billingInterval: string
  currentPeriodStart: string
  currentPeriodEnd: string
  trialEndsAt?: string
  plan?: Plan
}

export const PlanSubscriptionPage: React.FC = () => {
  const [subscription, setSubscription] = useState<Subscription | null>(null)
  const [plans, setPlans] = useState<Plan[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [upgradeNotice, setUpgradeNotice] = useState<string | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const [cancelReason, setCancelReason] = useState('')
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [actionMessage, setActionMessage] = useState<string | null>(null)

  const loadData = async () => {
    try {
      setLoading(true)
      setError(null)
      const [subRes, plansRes] = await Promise.all([
        apiClient.get<any>('/subscriptions/current'),
        apiClient.get<any[]>('/plans'),
      ])

      if (subRes && subRes.subscription) {
        setSubscription({
          ...subRes.subscription,
          plan: subRes.plan ? {
            id: subRes.plan.id,
            name: subRes.plan.name,
            slug: subRes.plan.slug,
            description: subRes.plan.description,
            tier: subRes.plan.name,
            monthlyPriceInr: Number(subRes.subscription.lockedPrice || 0),
            annualPriceInr: Math.round(Number(subRes.subscription.lockedPrice || 0) * 10),
            maxDoctors: subRes.plan.maxUsers || 1,
            maxChairs: subRes.plan.maxUsers || 1,
            planFeatures: (subRes.features || []).map((f: any) => ({
              featureKey: f.featureKey,
              name: f.name || f.featureKey?.replace(/_/g, ' ') || 'Feature',
              included: f.isEnabled !== undefined ? f.isEnabled : (f.included ?? true),
              limitValue: f.limitValue,
            })),
          } : undefined,
        })
      } else if (subRes && subRes.id) {
        setSubscription(subRes)
      } else {
        setSubscription(null)
      }

      if (Array.isArray(plansRes)) {
        const mapped = plansRes.map((p: any) => ({
          id: p.id,
          name: p.name,
          slug: p.slug,
          description: p.description,
          tier: p.name,
          monthlyPriceInr: Number(p.basePrice ?? p.monthlyPriceInr ?? 0),
          annualPriceInr: Number(p.annualPriceInr ?? Math.round(Number(p.basePrice || 0) * 10)),
          maxDoctors: Number(p.maxUsers || p.maxDoctors || 1),
          maxChairs: Number(p.maxUsers || p.maxChairs || 1),
          planFeatures: (p.features || p.planFeatures || []).map((f: any) => ({
            featureKey: f.featureKey || f.name,
            name: f.name || f.featureKey?.replace(/_/g, ' ') || 'Feature',
            included: f.isEnabled !== undefined ? f.isEnabled : (f.included ?? true),
            limitValue: f.limitValue,
          })),
        }))
        setPlans(mapped)
      } else {
        setPlans([])
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load subscription details')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadData()
  }, [])

  const handleCancelSubscription = async () => {
    if (cancelling) return
    setCancelling(true)
    setError(null)
    setActionMessage(null)
    try {
      await apiClient.post('/subscriptions/cancel', {
        ...(cancelReason.trim() ? { reason: cancelReason.trim() } : {}),
      })
      setConfirmCancel(false)
      setCancelReason('')
      setActionMessage('Subscription cancelled. Your clinic account has been moved to read-only status.')
      await loadData()
    } catch (err: any) {
      setError(err?.message || 'Unable to cancel subscription.')
    } finally {
      setCancelling(false)
    }
  }

  const handleUpgradeClick = (planName: string) => {
    setUpgradeNotice(`To upgrade your clinic to the ${planName} edition or add operatory chairs, please contact DocMatrix Enterprise Onboarding (+91 98765 00000 or support@docmatrix.dental).`)
    setTimeout(() => setUpgradeNotice(null), 7000)
  }

  const displayPlans = plans

  return (
    <div style={{ maxWidth: '1100px', margin: '0 auto', padding: '32px 24px', fontFamily: 'inherit' }} data-testid="feature-page-set.plan">
      <header style={{ marginBottom: '32px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--teal-primary, #008891)', fontSize: '12px', fontWeight: 700, letterSpacing: '0.05em' }}>
          <ShieldCheck size={16} />
          <span>SUBSCRIPTION &amp; BILLING</span>
        </div>
        <h1 style={{ fontSize: '28px', fontWeight: 800, color: 'var(--text-strong, #0f172a)', margin: '6px 0 8px' }}>
          Plans &amp; Subscription Management
        </h1>
        <p style={{ color: 'var(--text-muted, #64748b)', fontSize: '14px', maxWidth: '680px' }}>
          Review your clinic&apos;s active subscription tier, manage operatory chair entitlements, and explore upgraded capabilities.
        </p>
      </header>

      {error && (
        <div role="alert" style={{ padding: '12px 18px', borderRadius: '8px', background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', fontSize: '13.5px', marginBottom: '20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <AlertCircle size={18} />
            <span>{error}</span>
          </div>
          <button type="button" onClick={loadData} style={{ padding: '6px 12px', borderRadius: '6px', border: '1px solid #fca5a5', background: '#ffffff', color: '#991b1b', fontSize: '12px', fontWeight: 600, cursor: 'pointer' }}>
            Retry
          </button>
        </div>
      )}

      {actionMessage && (
        <div role="status" style={{ padding: '12px 18px', borderRadius: '8px', background: '#f0fdf4', border: '1px solid #bbf7d0', color: '#166534', fontSize: '13.5px', marginBottom: '20px' }}>
          {actionMessage}
        </div>
      )}

      {upgradeNotice && (
        <div style={{
          padding: '12px 18px',
          borderRadius: '8px',
          background: 'rgba(0, 136, 145, 0.1)',
          border: '1px solid var(--teal-primary, #008891)',
          color: 'var(--text-strong, #0f172a)',
          fontSize: '13.5px',
          marginBottom: '24px',
          display: 'flex',
          alignItems: 'center',
          gap: '10px'
        }}>
          <Sparkles size={18} color="var(--teal-primary, #008891)" />
          <span>{upgradeNotice}</span>
        </div>
      )}

      {/* Active Subscription Status Card */}
      <section style={{
        background: 'linear-gradient(135deg, var(--surface-raised, #ffffff) 0%, var(--surface-alt, #f8fafc) 100%)',
        border: '1px solid var(--teal-border, rgba(0, 136, 145, 0.3))',
        borderRadius: '16px',
        padding: '24px 28px',
        marginBottom: '40px',
        boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.05)'
      }}>
        {loading ? (
          <p role="status" style={{ margin: 0, color: 'var(--text-muted, #64748b)', fontSize: '14px' }}>
            Loading subscription details…
          </p>
        ) : subscription ? (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '16px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{
                  background: 'var(--teal-primary, #008891)',
                  color: '#ffffff',
                  padding: '4px 10px',
                  borderRadius: '9999px',
                  fontSize: '12px',
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  letterSpacing: '0.04em'
                }}>
                  {subscription.status}
                </span>
                {subscription.billingInterval && (
                  <span style={{ color: 'var(--teal-primary, #008891)', fontSize: '13px', fontWeight: 600 }}>
                    {subscription.billingInterval} CYCLE
                  </span>
                )}
              </div>
              <h2 style={{ fontSize: '22px', fontWeight: 800, color: 'var(--text-strong, #0f172a)', margin: '12px 0 6px' }}>
                {subscription.plan?.name || 'Active Subscription'}
              </h2>
              {subscription.plan?.description && (
                <p style={{ color: 'var(--text-muted, #64748b)', fontSize: '14px', margin: 0 }}>
                  {subscription.plan.description}
                </p>
              )}
              {(subscription.status === 'ACTIVE' || subscription.status === 'TRIALING') && (
                <div style={{ marginTop: '14px' }}>
                  {!confirmCancel ? (
                    <button
                      type="button"
                      onClick={() => setConfirmCancel(true)}
                      style={{
                        padding: '7px 14px',
                        borderRadius: '8px',
                        border: '1px solid #fca5a5',
                        background: '#ffffff',
                        color: '#b91c1c',
                        fontSize: '12.5px',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      Cancel Subscription
                    </button>
                  ) : (
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
                      <input
                        type="text"
                        placeholder="Reason for cancellation (optional)"
                        value={cancelReason}
                        onChange={(e) => setCancelReason(e.target.value)}
                        disabled={cancelling}
                        style={{ padding: '6px 10px', borderRadius: '6px', border: '1px solid var(--line-strong, #cbd5e1)', fontSize: '12.5px', minWidth: '220px' }}
                      />
                      <button
                        type="button"
                        disabled={cancelling}
                        onClick={handleCancelSubscription}
                        style={{ padding: '7px 12px', borderRadius: '6px', border: 'none', background: '#dc2626', color: '#ffffff', fontSize: '12.5px', fontWeight: 600, cursor: cancelling ? 'wait' : 'pointer' }}
                      >
                        {cancelling ? 'Cancelling…' : 'Confirm Cancel'}
                      </button>
                      <button
                        type="button"
                        disabled={cancelling}
                        onClick={() => { setConfirmCancel(false); setCancelReason('') }}
                        style={{ padding: '7px 12px', borderRadius: '6px', border: '1px solid var(--line-strong, #cbd5e1)', background: 'transparent', fontSize: '12.5px', cursor: 'pointer' }}
                      >
                        Keep Plan
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div style={{
              background: 'var(--surface-sunken, #ffffff)',
              border: '1px solid var(--line-strong, #d1fae5)',
              borderRadius: '12px',
              padding: '14px 20px',
              minWidth: '220px'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-muted, #6b7280)', fontSize: '12px', marginBottom: '4px' }}>
                <Calendar size={14} />
                <span>{subscription.trialEndsAt ? 'Trial Ends' : 'Current Term Ends'}</span>
              </div>
              <div style={{ fontSize: '16px', fontWeight: 700, color: 'var(--text-strong, #111827)' }}>
                {(subscription.trialEndsAt || subscription.currentPeriodEnd)
                  ? new Date(subscription.trialEndsAt || subscription.currentPeriodEnd).toLocaleDateString('en-IN', { year: 'numeric', month: 'short', day: 'numeric' })
                  : 'Not specified'}
              </div>
            </div>
          </div>
        ) : (
          <div>
            <h2 style={{ fontSize: '18px', fontWeight: 700, color: 'var(--text-strong, #0f172a)', margin: '0 0 6px' }}>
              No active subscription
            </h2>
            <p style={{ color: 'var(--text-muted, #64748b)', fontSize: '14px', margin: 0 }}>
              This clinic does not currently have an active subscription record. Select a plan below or contact onboarding to provision one.
            </p>
          </div>
        )}
      </section>

      {/* Available Plans Grid */}
      <section>
        <h2 style={{ fontSize: '20px', fontWeight: 700, color: 'var(--text-strong, #111827)', marginBottom: '8px' }}>
          Available Clinical Editions
        </h2>
        <p style={{ color: 'var(--text-muted, #6b7280)', fontSize: '14px', marginBottom: '24px' }}>
          Select the edition that best matches your practice volume and number of operatory chairs.
        </p>

        {!loading && displayPlans.length === 0 ? (
          <p style={{ color: 'var(--text-muted, #64748b)', fontSize: '14px' }}>
            No subscription plans are currently available.
          </p>
        ) : (
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
          gap: '24px'
        }}>
          {displayPlans.map((plan) => {
            const isCurrent = Boolean(subscription?.plan?.slug) && subscription?.plan?.slug === plan.slug
            return (
              <div
                key={plan.id}
                style={{
                  background: 'var(--surface-raised, #ffffff)',
                  border: isCurrent ? '2px solid var(--teal-primary, #008891)' : '1px solid var(--line, #e5e7eb)',
                  borderRadius: '16px',
                  padding: '24px',
                  position: 'relative',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  boxShadow: isCurrent ? '0 10px 15px -3px rgba(0, 136, 145, 0.15)' : '0 1px 3px rgba(0,0,0,0.05)'
                }}
              >
                {isCurrent && (
                  <span style={{
                    position: 'absolute',
                    top: '-12px',
                    right: '20px',
                    background: 'var(--teal-primary, #008891)',
                    color: '#ffffff',
                    padding: '2px 10px',
                    borderRadius: '9999px',
                    fontSize: '11px',
                    fontWeight: 700,
                    textTransform: 'uppercase'
                  }}>
                    Current Plan
                  </span>
                )}
                <div>
                  <h3 style={{ fontSize: '18px', fontWeight: 800, color: 'var(--text-strong, #111827)', margin: '0 0 6px' }}>
                    {plan.name}
                  </h3>
                  <p style={{ color: 'var(--text-muted, #6b7280)', fontSize: '13px', minHeight: '38px', margin: '0 0 16px' }}>
                    {plan.description}
                  </p>

                  <div style={{ display: 'flex', alignItems: 'baseline', gap: '4px', marginBottom: '20px' }}>
                    <span style={{ fontSize: '28px', fontWeight: 800, color: 'var(--teal-primary, #008891)' }}>
                      ₹{(plan.monthlyPriceInr || 0).toLocaleString('en-IN')}
                    </span>
                    <span style={{ color: 'var(--text-muted, #6b7280)', fontSize: '13px' }}>/ month</span>
                  </div>

                  <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 24px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    <li style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: 'var(--text, #374151)' }}>
                      <Check size={16} color="var(--teal-primary, #008891)" />
                      <span><strong style={{ color: 'var(--text-strong)' }}>{plan.maxDoctors || 1}</strong> Doctor Seat{(plan.maxDoctors || 1) > 1 ? 's' : ''} Included</span>
                    </li>
                    <li style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: 'var(--text, #374151)' }}>
                      <Check size={16} color="var(--teal-primary, #008891)" />
                      <span><strong style={{ color: 'var(--text-strong)' }}>{plan.maxChairs || 1}</strong> Operatory Chair{(plan.maxChairs || 1) > 1 ? 's' : ''}</span>
                    </li>
                    {(plan.planFeatures || []).map((feat) => (
                      <li key={feat.featureKey} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: feat.included ? 'var(--text, #374151)' : 'var(--text-muted, #94a3b8)' }}>
                        <Check size={16} color={feat.included ? 'var(--teal-primary, #008891)' : '#cbd5e1'} />
                        <span>
                          {feat.name}
                          {feat.limitValue !== undefined && feat.limitValue !== null ? ` (${feat.limitValue})` : ''}
                          {!feat.included ? ' — Not included' : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>

                <button
                  type="button"
                  disabled={isCurrent}
                  onClick={() => !isCurrent && handleUpgradeClick(plan.name)}
                  style={{
                    width: '100%',
                    padding: '10px 16px',
                    borderRadius: '8px',
                    fontSize: '14px',
                    fontWeight: 600,
                    cursor: isCurrent ? 'default' : 'pointer',
                    background: isCurrent ? 'var(--surface-sunken, #f3f4f6)' : 'var(--teal-primary, #008891)',
                    color: isCurrent ? 'var(--text-muted, #9ca3af)' : '#ffffff',
                    border: isCurrent ? '1px solid var(--line-strong)' : 'none',
                    transition: 'transform 0.2s, opacity 0.2s, color 0.2s, background-color 0.2s, border-color 0.2s, box-shadow 0.2s, filter 0.2s, width 0.2s'
                  }}
                >
                  {isCurrent ? 'Active Subscription' : 'Upgrade Plan'}
                </button>
              </div>
            )
          })}
        </div>
        )}
      </section>
    </div>
  )
}

export default PlanSubscriptionPage
