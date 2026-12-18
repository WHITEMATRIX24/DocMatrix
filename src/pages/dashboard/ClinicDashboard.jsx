import React, { useMemo, useEffect, useState } from 'react'
import {
  ArrowUpRight, ArrowRight, Plus, UserPlus, ChevronRight, Armchair, Clock, CircleAlert, CheckCircle2, ShieldAlert
} from 'lucide-react'
import { apiClient, getStoredToken } from '@/services/apiClient'
import { getHttpErrorStatus } from '@/services/branchStaffApi'
import { isBranchAdminWithoutBranch } from '@/services/permissions'
import { invoiceBalance, isDemoSession, useClinicData } from '@/services/clinicStore'


const CHAIR_TONES = { occupied: 'teal', waiting: 'amber', sanitizing: 'violet', ready: 'green' }

function greetingFor(hour) {
  if (hour < 12) return 'Good morning'
  if (hour < 17) return 'Good afternoon'
  return 'Good evening'
}

function shortName(name = '') {
  const parts = name.replace(/\s*\(.*\)\s*/, '').trim().split(/\s+/)
  if (/^dr\.?$/i.test(parts[0]) && parts[1]) return `Dr. ${parts[1]}`
  return parts[0] || 'there'
}

function initials(name) {
  if (!name) return 'PT'
  return name.split(' ').map((p) => p[0]).slice(0, 2).join('').toUpperCase()
}

const RULER_TICKS = 41

// Ruler with a marker at the given percentage, as in a measuring scale
function Ruler({ value = 0 }) {
  const safeVal = Math.min(Math.max(value, 0), 100)
  return (
    <div className="dmx-ruler" aria-hidden="true">
      {Array.from({ length: RULER_TICKS }, (_, i) => (
        <i key={i} className={i % 5 === 0 ? 'is-major' : ''} />
      ))}
      <span className="dmx-ruler-marker" style={{ left: `${safeVal}%` }} />
    </div>
  )
}

export default function ClinicDashboard({ currentUser, navigateTo }) {
  const { patients = [], appointments = [], invoices = [], syncStatus, syncError, syncErrorStatus } = useClinicData()
  const [now, setNow] = useState(() => new Date())
  const [profile, setProfile] = useState(null)
  const [clinic403Message, setClinic403Message] = useState(null)
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000)
    let mounted = true
    setClinic403Message(null)
    if (getStoredToken()) {
      apiClient.get('/clinics/my-clinic')
        .then(data => { if (mounted) setProfile(data) })
        .catch(err => {
          if (mounted && getHttpErrorStatus(err) === 403 && currentUser?.role === 'BRANCH_ADMIN') {
            setClinic403Message(err?.message || 'Branch assignment required before accessing clinic data.')
          }
        })
    }
    return () => { mounted = false; clearInterval(timer) }
  }, [currentUser?.clinicId, currentUser?.role, currentUser?.branchId])
  const timezone = profile?.timezone || 'Asia/Kolkata'
  const dateLabel = now.toLocaleDateString('en-IN', { timeZone: timezone, weekday: 'long', day: 'numeric', month: 'long' })
  const dateParts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(now).map(p => [p.type, p.value]))
  const todayStr = `${dateParts.year}-${dateParts.month}-${dateParts.day}`
  const currentHour = Number(dateParts.hour)
  const hourNumbers = Array.from({ length: 24 }, (_, hour) => hour)
  const HOURS = hourNumbers.map(hour => `${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'}`)
  const NOW_INDEX = currentHour

  // Real Appointments Scheduled for Today
  const todayAppts = useMemo(() => {
    return appointments.filter((a) => a.date === todayStr && a.status !== 'cancelled')
  }, [appointments, todayStr])

  const completedToday = useMemo(() => {
    return todayAppts.filter((a) => a.status === 'completed')
  }, [todayAppts])

  const waitingPatients = useMemo(() => {
    return todayAppts.filter((a) => a.status === 'checked-in')
  }, [todayAppts])

  const inConsultation = useMemo(() => {
    return todayAppts.filter((a) => a.status === 'in-progress')
  }, [todayAppts])

  const upNextAppointments = useMemo(() => {
    return todayAppts.filter((a) => a.status === 'scheduled' || a.status === 'confirmed' || a.status === 'checked-in').slice(0, 4)
  }, [todayAppts])

  // Real Dynamic KPI Metrics
  const kpis = useMemo(() => {
    const totalToday = todayAppts.length
    const compCount = completedToday.length
    const compPct = totalToday > 0 ? Math.round((compCount / totalToday) * 100) : 0
    const totalDues = invoices.reduce((sum, i) => sum + invoiceBalance(i), 0)

    return [
      {
        label: "Today's appointments",
        value: String(totalToday),
        delta: totalToday > 0 ? `${totalToday} visits` : '0 booked',
        deltaNote: 'scheduled for today',
        route: '/appointments/calendar'
      },
      {
        label: 'Completed visits',
        value: String(compCount),
        delta: `${compPct}%`,
        deltaNote: 'of today’s book seen',
        route: '/appointments/details'
      },
      {
        label: 'Active clinic patients',
        value: String(patients.length),
        delta: `${patients.length} total`,
        deltaNote: 'registered patient files',
        route: '/patients/list'
      },
      {
        label: 'Waiting in queue',
        value: String(waitingPatients.length),
        delta: `${waitingPatients.length} waiting`,
        deltaNote: 'reception check-in',
        tone: waitingPatients.length > 0 ? 'warn' : undefined,
        route: '/appointments/queue'
      }
    ]
  }, [todayAppts, completedToday, patients, waitingPatients, invoices])

  // Real 4 Operatory Chairs Monitor
  const operatoryChairs = useMemo(() => {
    const suites = [...new Set(appointments.map(a => a.chair).filter(Boolean))].sort().map(name => ({ id: name, name, operatory: name }))

    return suites.map((s, idx) => {
      // Find appointment currently in this chair
      const activeAppt = todayAppts.find((a) => {
        const chairMatch = a.chair === s.name
        return chairMatch && (a.status === 'in-progress' || a.status === 'checked-in')
      })

      if (activeAppt) {
        const patientRec = patients.find((p) => p.id === activeAppt.patientId)
        const patientName = patientRec ? `${patientRec.firstName} ${patientRec.lastName}`.trim() : (activeAppt.patientId || 'Patient')
        const isInProgress = activeAppt.status === 'in-progress'

        return {
          id: s.id,
          operatory: s.operatory,
          doctor: activeAppt.doctor || 'Doctor',
          patient: patientName,
          proc: activeAppt.treatmentType || activeAppt.visitType || 'Clinical Consultation',
          status: isInProgress ? 'In Consultation' : 'Waiting in Queue',
          type: isInProgress ? 'occupied' : 'waiting',
          elapsed: activeAppt.time || 'Today'
        }
      }

      return {
        id: s.id,
        operatory: s.operatory,
        doctor: 'Unassigned',
        patient: 'Operatory Ready',
        proc: 'Available for scheduling',
        status: 'Ready',
        type: 'ready',
        elapsed: 'Vacant'
      }
    })
  }, [todayAppts, patients, appointments])

  const activeChairCount = operatoryChairs.filter((c) => c.type === 'occupied' || c.type === 'waiting').length

  // Real Hourly Activity Distribution
  const { bookedPerHour, completedPerHour, chartMax } = useMemo(() => {
    const booked = Array(24).fill(0)
    const completed = Array(24).fill(0)

    for (const a of todayAppts) {
      if (!a.time) continue
      const hour = parseInt(a.time.split(':')[0], 10)
      // 9 AM is index 0, 10 AM is 1 ... 5 PM (17) is 8
      const idx = hour
      if (idx >= 0 && idx < 24) {
        booked[idx]++
        if (a.status === 'completed') {
          completed[idx]++
        }
      }
    }

    const maxCount = Math.max(...booked, 4)
    return { bookedPerHour: booked, completedPerHour: completed, chartMax: maxCount }
  }, [todayAppts])

  // Real Patient Reminders based on real medical alerts
  const alertReminders = useMemo(() => {
    const list = []
    const alertPatients = patients.filter((p) => p.allergies === 'yes' || p.conditions === 'yes')

    for (const p of alertPatients.slice(0, 3)) {
      list.push({
        tone: 'red',
        icon: CircleAlert,
        title: `Medical Alert: ${p.firstName} ${p.lastName}`,
        note: p.allergiesDetails || p.conditionsDetails || 'Allergies noted in chart',
        route: `/patients/${p.id}`
      })
    }
    return list
  }, [patients])

  const completionPct = todayAppts.length > 0 ? Math.round((completedToday.length / todayAppts.length) * 100) : 0

  const isUnassignedBranchAdminBlocked =
    !isDemoSession() &&
    currentUser?.role === 'BRANCH_ADMIN' &&
    (Boolean(clinic403Message) ||
      (syncStatus === 'FAILED' && (syncErrorStatus === 403 || isBranchAdminWithoutBranch(currentUser))))

  if (isUnassignedBranchAdminBlocked) {
    return (
      <section className="dmx-dashboard" data-testid="dashboard-branch-assignment-required" role="alert">
        <div
          style={{
            background: 'rgba(220, 38, 38, 0.08)',
            border: '1px solid rgba(220, 38, 38, 0.35)',
            borderRadius: '14px',
            padding: '24px 28px',
            display: 'flex',
            alignItems: 'flex-start',
            gap: '14px',
            color: 'var(--tone-red, #991b1b)',
          }}
        >
          <ShieldAlert size={24} style={{ flexShrink: 0, marginTop: '2px' }} />
          <div>
            <h1 style={{ fontSize: '20px', fontWeight: 700, margin: '0 0 6px 0' }}>
              Branch Assignment Required
            </h1>
            <p style={{ margin: 0, fontSize: '14px', lineHeight: 1.5 }}>
              {clinic403Message ||
                syncError ||
                'Your Branch Administrator account is not assigned to any clinic branch. All clinic endpoints return 403 Forbidden until an Organization Administrator assigns your branch.'}
            </p>
          </div>
        </div>
      </section>
    )
  }

  return (
    <section className="dmx-dashboard">
      <header className="dmx-hero">
        <div className="dmx-hero-copy">
          <div className="dmx-eyebrow">
            <span className="dmx-live-dot" />
            <span>Clinic Operations Dashboard</span>
            <span className="dmx-eyebrow-sep" />
            <span>{dateLabel}</span>
          </div>
          <h1>
            {greetingFor(currentHour)}, <strong>{shortName(currentUser.name || currentUser.fullName)}</strong>
          </h1>
          <p>
            {currentUser.clinicName || 'Your clinic'} has <strong>{todayAppts.length} patient{todayAppts.length === 1 ? '' : 's'}</strong> booked today,{' '}
            <strong>{activeChairCount} chairs</strong> with active appointments.
          </p>
        </div>
        <div className="dmx-hero-actions">
          <button className="dmx-btn dmx-btn-ghost" onClick={() => navigateTo('/patients/new')}>
            <UserPlus size={15} /> Add patient
          </button>
          <button className="dmx-btn dmx-btn-primary" onClick={() => navigateTo('/appointments/new')}>
            <Plus size={15} /> Book appointment
          </button>
        </div>
      </header>

      <div className="dmx-overview">
        <button className="dmx-glow" onClick={() => navigateTo('/appointments/calendar')}>
          <div className="dmx-glow-head">
            <span>Today’s progress</span>
            <span className="dmx-glow-chip"><span className="dmx-live-dot" /> Live</span>
          </div>
          <div className="dmx-glow-value">
            <strong className="dmx-dot">{completionPct}</strong>
            <span>%</span>
          </div>
          <p>{completedToday.length} of {todayAppts.length} visit{todayAppts.length === 1 ? '' : 's'} completed</p>
          <Ruler value={completionPct} />
        </button>

        <div className="dmx-kpi-grid">
          {kpis.map((kpi, i) => (
            <button
              key={kpi.label}
              className={`dmx-kpi ${kpi.tone === 'warn' ? 'is-warn' : ''}`}
              style={{ '--i': i }}
              onClick={() => navigateTo(kpi.route)}
            >
              <div className="dmx-kpi-top">
                <span className="dmx-kpi-label">{kpi.label}</span>
                <span className="dmx-kpi-go" aria-hidden="true"><ArrowUpRight size={15} /></span>
              </div>
              <div className="dmx-kpi-body">
                <strong className="dmx-dot">{kpi.value}</strong>
                <span className="dmx-chip">{kpi.delta}</span>
              </div>
              <p className="dmx-kpi-note">{kpi.deltaNote}</p>
            </button>
          ))}
        </div>
      </div>

      <div className="dmx-grid-main">
        <section className="dmx-card dmx-activity">
          <div className="dmx-card-head">
            <div>
              <h2>Appointment activity</h2>
              <p>Booked and completed visits by hour</p>
            </div>
            <button className="dmx-link" onClick={() => navigateTo('/appointments/calendar')}>
              View schedule <ArrowRight size={14} />
            </button>
          </div>

          <div className="dmx-chart" role="img" aria-label={`${todayAppts.length} appointments booked today, ${completedToday.length} completed`}>
            <div className="dmx-chart-grid" aria-hidden="true">
              {[4, 3, 2, 1, 0].map((n) => <span key={n} data-label={Math.round(chartMax * n / 4)} />)}
            </div>
            <div className="dmx-chart-bars">
              {HOURS.map((hour, i) => {
                const bCount = bookedPerHour[i] || 0
                const cCount = completedPerHour[i] || 0
                const bHeight = chartMax > 0 ? (bCount / chartMax) * 100 : 0
                const cHeight = bCount > 0 ? (cCount / bCount) * 100 : 0

                return (
                  <div key={hour} className={`dmx-bar ${i === NOW_INDEX ? 'is-now' : ''} ${i > NOW_INDEX ? 'is-future' : ''}`}>
                    <div className="dmx-bar-track" style={{ height: `${bHeight}%` }}>
                      <span className="dmx-bar-fill" style={{ height: `${cHeight}%` }} />
                      <span className="dmx-bar-tip">
                        <strong>{hour}</strong>
                        {bCount} booked · {cCount} done
                      </span>
                    </div>
                    <small>{i === NOW_INDEX ? 'Now' : hour}</small>
                  </div>
                )
              })}
            </div>
          </div>

          <div className="dmx-chart-legend">
            <span><i className="is-done" /> Completed</span>
            <span><i className="is-booked" /> Booked</span>
            <span className="dmx-chart-total">{completedToday.length} of {todayAppts.length} seen</span>
          </div>
        </section>

        <section className="dmx-card dmx-chairs">
          <div className="dmx-card-head">
            <div>
              <h2>Chairs right now</h2>
              <p>Based on appointment status and assigned chairs</p>
            </div>
            <span className="dmx-pill dmx-pill-live"><span className="dmx-live-dot" /> Live</span>
          </div>
          <ul className="dmx-chair-list">
            {operatoryChairs.length === 0 && <li>No chair assignments recorded.</li>}
            {operatoryChairs.map((chair, i) => {
              const [room, specialty] = chair.operatory.split(' • ')
              return (
                <li key={chair.id} className={`dmx-chair tone-${CHAIR_TONES[chair.type] || 'teal'}`}>
                  <span className="dmx-chair-icon"><Armchair size={16} /></span>
                  <div className="dmx-chair-body">
                    <div className="dmx-chair-row">
                      <strong>{chair.patient}</strong>
                      <span className="dmx-chair-status">{chair.status}</span>
                    </div>
                    <small>{chair.proc}</small>
                    <small className="dmx-chair-meta">
                      {room} · {specialty || `Chair ${i + 1}`} · {chair.elapsed}
                    </small>
                  </div>
                </li>
              )
            })}
          </ul>
        </section>
      </div>

      <div className="dmx-grid-lower">
        <section className="dmx-card dmx-upnext">
          <div className="dmx-card-head">
            <div>
              <h2>Up next</h2>
              <p>Remaining patients scheduled for today</p>
            </div>
            <button className="dmx-link" onClick={() => navigateTo('/patients/list')}>
              All patients <ArrowRight size={14} />
            </button>
          </div>
          {upNextAppointments.length === 0 ? (
            <div className="dmx-empty">
              <span className="dmx-empty-icon"><Clock size={20} /></span>
              <p>No upcoming appointments today</p>
              <button className="dmx-link" onClick={() => navigateTo('/appointments/new')}>
                Book an appointment <ArrowRight size={13} />
              </button>
            </div>
          ) : (
            <ul className="dmx-queue">
              {upNextAppointments.map((appt) => {
                const patientRec = patients.find((p) => p.id === appt.patientId)
                const patientName = patientRec ? `${patientRec.firstName} ${patientRec.lastName}`.trim() : (appt.patientId || 'Patient')
                const hasAlert = patientRec && (patientRec.allergies === 'yes' || patientRec.conditions === 'yes')

                return (
                  <li key={appt.id}>
                    <button className="dmx-queue-row" onClick={() => navigateTo('/appointments/details')}>
                      <span className="dmx-queue-time"><Clock size={12} /> {appt.time}</span>
                      <span className="dmx-avatar">{initials(patientName)}</span>
                      <span className="dmx-queue-main">
                        <strong>{patientName}</strong>
                        <small>{appt.treatmentType || appt.visitType}</small>
                      </span>
                      {hasAlert && <span className="dmx-pill dmx-pill-alert">Alert</span>}
                      <ChevronRight size={16} className="dmx-row-chevron" />
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        <section className="dmx-card dmx-reminders">
          <div className="dmx-card-head">
            <div>
              <h2>Clinic reminders</h2>
              <p>Items that need attention</p>
            </div>
            <span className="dmx-count">{alertReminders.length}</span>
          </div>
          {alertReminders.length === 0 ? (
            <div className="dmx-empty is-positive">
              <span className="dmx-empty-icon"><CheckCircle2 size={20} /></span>
              <p>All caught up</p>
              <small>No active medical alerts need attention.</small>
            </div>
          ) : (
            <ul className="dmx-reminder-list">
              {alertReminders.map((r) => {
                const Icon = r.icon
                return (
                  <li key={r.title}>
                    <button className={`dmx-reminder tone-${r.tone}`} onClick={() => navigateTo(r.route)}>
                      <span className="dmx-reminder-icon"><Icon size={15} /></span>
                      <span className="dmx-reminder-text">
                        <strong>{r.title}</strong>
                        <small>{r.note}</small>
                      </span>
                      <ChevronRight size={16} className="dmx-row-chevron" />
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </section>

      </div>
    </section>
  )
}
