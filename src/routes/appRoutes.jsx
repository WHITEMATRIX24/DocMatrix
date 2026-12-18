import React, { Suspense, lazy } from 'react'
import { Routes, Route, Navigate, useLocation, Outlet } from 'react-router-dom'
import { OPERATION_ROLES, canClinic, isFeatureRestrictedForUser } from '@/services/permissions'
import { getSafeNextPath } from '@/services/authSession'
import { FEATURE_REGISTRY } from '@/features/registry'
import { LAUNCH_PAGE_MAP } from '@/features/pageMap'
import AreaPage from '@/pages/areas/AreaPage'
import AppointmentsWorkspace from '@/pages/appointments/AppointmentsWorkspace'
import BillingWorkspace from '@/pages/billing/BillingWorkspace'
import ReportsWorkspace from '@/pages/reports/ReportsWorkspace'
import { canRoleSeeMoney } from '@/pages/reports/ReportsShared'
import NotBuiltYetPage from '@/pages/common/NotBuiltYetPage'
import NotFoundPage from '@/pages/error/NotFoundPage'
import ForbiddenPage from '@/pages/error/ForbiddenPage'
import TermsPage from '@/pages/legal/TermsPage'
import PrivacyPage from '@/pages/legal/PrivacyPage'
import StaffPortal from '@/StaffPortal'

// Lazy-load secondary/heavy route components
const AccountSecurity = lazy(() => import('@/pages/AccountSecurity'))
const VerifyEmail = lazy(() => import('@/pages/VerifyEmail'))
const ResetPassword = lazy(() => import('@/pages/ResetPassword'))
const ForgotPassword = lazy(() => import('@/pages/ForgotPassword'))
const Hero38 = lazy(() => import('@/components/originkit/hero-38'))
const ComingSoonPage = lazy(() => import('@/pages/roadmap/ComingSoonPage'))
const AppointmentDetailsPage = lazy(() => import('@/pages/appointments/AppointmentDetailsPage'))
const BillingOverviewPage = lazy(() => import('@/pages/billing/BillingOverviewPage'))
const PlatformAdminPage = lazy(() => import('@/pages/admin/PlatformAdminPage'))
const RecordConsultationPage = lazy(() => import('@/pages/clinical/RecordConsultationPage'))
// Booking conversion is merged into Follow-ups; the separate income/expense report remains outside this view.
const MOVED_REPORT_PAGES = { 'rep.income-expense': '/reports', 'rep.conversion': '/reports/follow-ups' }

// Old report links keep the selected period
function ReportRedirect({ to }) {
  const { search } = useLocation()
  return <Navigate to={{ pathname: to, search }} replace />
}

const lazyComponents = {}
for (const page of LAUNCH_PAGE_MAP) {
  lazyComponents[page.id] = lazy(page.importFn)
}

const PageFallback = () => (
  <div style={{ maxWidth: '800px', margin: '40px auto', padding: '24px' }} role="status">
    <div style={{ height: '24px', width: '120px', background: '#e9e9e5', borderRadius: '4px', marginBottom: '16px' }} />
    <div style={{ height: '36px', width: '280px', background: '#e9e9e5', borderRadius: '6px', marginBottom: '24px' }} />
    <div style={{ height: '140px', width: '100%', background: '#f4f6f5', borderRadius: '12px' }} />
  </div>
)

// Protected Route Guard (Problem P2 & Decision D4)
function ProtectedRoute({ currentUser, sessionChecked = true, sessionRestoring = false, allowedRoles, featureId, children }) {
  const location = useLocation()

  if (!currentUser) {
    if (!sessionChecked || sessionRestoring) return <PageFallback />
    const next = encodeURIComponent(location.pathname + location.search)
    return <Navigate to={`/login?next=${next}`} replace />
  }

  if (currentUser.accountSetupRequired) return <Navigate to="/account-security" replace />

  if (currentUser.isPlatformAdmin) return <Navigate to="/admin" replace />

  if (featureId && isFeatureRestrictedForUser(featureId, currentUser)) {
    return <Navigate to="/forbidden" replace />
  }

  const clinicalWriter = allowedRoles === OPERATION_ROLES['clinical.write'] && canClinic(currentUser, 'clinical.write')
  if (allowedRoles && !clinicalWriter && !allowedRoles.includes(currentUser.role)) {
    return <Navigate to="/forbidden" replace />
  }

  return children
}

function AuthenticatedAuthRedirect({ currentUser, fallback }) {
  const { search } = useLocation()
  if (currentUser && !currentUser.isPlatformAdmin) {
    const next = getSafeNextPath(new URLSearchParams(search).get('next'))
    return <Navigate to={next} replace />
  }
  return fallback
}

export function AppRoutes({
  currentUser,
  sessionChecked = true,
  sessionRestoring = false,
  onLoginSuccess,
  onLogout,
  renderLandingPage
}) {
  return (
    <Routes>
      <Route path="/account-security" element={currentUser ? <Suspense fallback={<PageFallback />}><AccountSecurity /></Suspense> : (!sessionChecked || sessionRestoring) ? <PageFallback /> : <Navigate to="/login" replace />} />
      <Route path="/verify-email" element={<Suspense fallback={<PageFallback />}><VerifyEmail /></Suspense>} />
      <Route path="/reset-password" element={<Suspense fallback={<PageFallback />}><ResetPassword /></Suspense>} />
      <Route path="/admin" element={<Suspense fallback={<PageFallback />}><PlatformAdminPage /></Suspense>} />
      <Route path="/admin/*" element={<Navigate to="/admin" replace />} />
      {/* 1. Public Landing Page */}
      <Route path="/" element={renderLandingPage()} />

      {/* 2. Public Authentication Views (Logged-in clinic users redirect to safe next path or /dashboard) */}
      <Route
        path="/login"
        element={<AuthenticatedAuthRedirect currentUser={currentUser} fallback={renderLandingPage('login')} />}
      />
      <Route
        path="/signup"
        element={<AuthenticatedAuthRedirect currentUser={currentUser} fallback={renderLandingPage('signup')} />}
      />
      <Route path="/forgot-password" element={<Suspense fallback={<PageFallback />}><ForgotPassword /></Suspense>} />
      <Route path="/solutions/:id" element={renderLandingPage('solution')} />

      {/* 3. Public Legal & Error Pages */}
      <Route path="/hero-38" element={<Suspense fallback={<PageFallback />}><Hero38 /></Suspense>} />
      <Route path="/terms" element={<TermsPage />} />
      <Route path="/privacy" element={<PrivacyPage />} />
      <Route path="/forbidden" element={<ForbiddenPage />} />

      {/* 4. Protected Clinic Layout & Submodules (Persistent Shell) */}
      <Route
        element={
          <ProtectedRoute currentUser={currentUser} sessionChecked={sessionChecked} sessionRestoring={sessionRestoring}>
            <StaffPortal user={currentUser} onLogout={onLogout}>
              <Outlet />
            </StaffPortal>
          </ProtectedRoute>
        }
      >
        <Route path="/dashboard" element={null} />

        {/* 5. Protected Area Hub Pages (Decision D4: Accounts and Settings role-limited) */}
        <Route
          path="/appointments"
          element={<Navigate to="/appointments/calendar" replace />}
        />
        <Route
          path="/appointments/details"
          element={
            <ProtectedRoute currentUser={currentUser} allowedRoles={OPERATION_ROLES['appointment.read']}>
              <AppointmentsWorkspace activeFeatureId="appt.details-list">
                <Suspense fallback={<PageFallback />}>
                  <AppointmentDetailsPage />
                </Suspense>
              </AppointmentsWorkspace>
            </ProtectedRoute>
          }
        />
        <Route
          path="/patients"
          element={<AreaPage areaKey="patients" />}
        />
        <Route
          path="/patients/:id/prescriptions"
          element={
            <ProtectedRoute currentUser={currentUser} allowedRoles={OPERATION_ROLES['clinical.read']}>
              <Suspense fallback={<PageFallback />}>
                {React.createElement(lazyComponents['pat.profile'])}
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/patients/:id/notes"
          element={
            <ProtectedRoute currentUser={currentUser} allowedRoles={OPERATION_ROLES['clinical.read']}>
              <Suspense fallback={<PageFallback />}>
                {React.createElement(lazyComponents['pat.profile'])}
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/patients/:id/plans"
          element={
            <ProtectedRoute currentUser={currentUser} allowedRoles={OPERATION_ROLES['clinical.read']}>
              <Suspense fallback={<PageFallback />}>
                {React.createElement(lazyComponents['pat.profile'])}
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/patients/:id/treatment-plans"
          element={
            <ProtectedRoute currentUser={currentUser} allowedRoles={OPERATION_ROLES['clinical.read']}>
              <Suspense fallback={<PageFallback />}>
                {React.createElement(lazyComponents['pat.profile'])}
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/patients/:id/x-rays"
          element={
            <ProtectedRoute currentUser={currentUser} allowedRoles={OPERATION_ROLES['document.read']}>
              <Suspense fallback={<PageFallback />}>
                {React.createElement(lazyComponents['pat.profile'])}
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/patients/:id/documents"
          element={
            <ProtectedRoute currentUser={currentUser} allowedRoles={OPERATION_ROLES['document.read']}>
              <Suspense fallback={<PageFallback />}>
                {React.createElement(lazyComponents['pat.profile'])}
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/clinical/notes/new"
          element={
            <ProtectedRoute currentUser={currentUser} allowedRoles={OPERATION_ROLES['clinical.write']}>
              <Suspense fallback={<PageFallback />}>
                <RecordConsultationPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/clinical/notes/:id/edit"
          element={
            <ProtectedRoute currentUser={currentUser} allowedRoles={OPERATION_ROLES['clinical.write']}>
              <Suspense fallback={<PageFallback />}>
                <RecordConsultationPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/clinical/notes/record"
          element={<Navigate to="/clinical/notes/new" replace />}
        />
        <Route
          path="/clinical/master-lists"
          element={<Navigate to="/settings/clinical-config?tab=procedures" replace />}
        />
        <Route
          path="/clinical/procedures"
          element={<Navigate to="/settings/clinical-config?tab=procedures" replace />}
        />
        <Route
          path="/clinical"
          element={<AreaPage areaKey="clinical" />}
        />
        <Route
          path="/billing"
          element={
            <ProtectedRoute currentUser={currentUser} allowedRoles={OPERATION_ROLES['billing.invoice.read']}>
              <BillingWorkspace activeFeatureId="bill.overview">
                <Suspense fallback={<PageFallback />}>
                  <BillingOverviewPage />
                </Suspense>
              </BillingWorkspace>
            </ProtectedRoute>
          }
        />
        <Route
          path="/accounts"
          element={
            <ProtectedRoute currentUser={currentUser} allowedRoles={['ORGANIZATION_ADMIN', 'ACCOUNTANT']}>
              <AreaPage areaKey="accounts" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/inventory"
          element={<AreaPage areaKey="inventory" />}
        />
        <Route
          path="/whatsapp"
          element={<AreaPage areaKey="whatsapp" />}
        />
        <Route
          path="/website"
          element={<AreaPage areaKey="website" />}
        />
        <Route path="/reports" element={<Navigate to={canRoleSeeMoney(currentUser?.role) ? '/reports/revenue' : '/reports/follow-ups'} replace />} />
        {/* Pending dues by age moved to Billing → Dues */}
        <Route path="/reports/dues-ageing" element={<Navigate to="/billing/dues" replace />} />
        <Route
          path="/settings"
          element={
            <ProtectedRoute currentUser={currentUser} allowedRoles={['ORGANIZATION_ADMIN', 'BRANCH_ADMIN']}>
              <AreaPage areaKey="settings" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/roadmap"
          element={<AreaPage areaKey="roadmap" />}
        />

        {/* 6. Protected 55 Launch Feature Sub-Pages */}
        {FEATURE_REGISTRY.filter((f) => f.phase === 'launch').map((feature) => {
          if (MOVED_REPORT_PAGES[feature.id]) {
            return <Route key={feature.id} path={feature.route} element={<ReportRedirect to={MOVED_REPORT_PAGES[feature.id]} />} />
          }
          const Component = lazyComponents[feature.id]
          if (!Component) return null

          const featurePage = (
            <Suspense fallback={<PageFallback />}>
              <Component />
            </Suspense>
          )

          return (
            <Route
              key={feature.id}
              path={feature.route}
              element={
                <ProtectedRoute currentUser={currentUser} allowedRoles={feature.roles} featureId={feature.id}>
                  {feature.area.toLowerCase() === 'appointments' ? (
                    <AppointmentsWorkspace activeFeatureId={feature.id}>{featurePage}</AppointmentsWorkspace>
                  ) : feature.area.toLowerCase() === 'billing' ? (
                    <BillingWorkspace activeFeatureId={feature.id}>{featurePage}</BillingWorkspace>
                  ) : feature.area.toLowerCase() === 'reports' ? (
                    <ReportsWorkspace activeFeatureId={feature.id} role={currentUser?.role}>{featurePage}</ReportsWorkspace>
                  ) : featurePage}
                </ProtectedRoute>
              }
            />
          )
        })}

        {/* 7. Protected Coming Soon for Roadmap Items */}
        <Route
          path="/coming-soon/:id"
          element={
            <ProtectedRoute currentUser={currentUser}>
              <Suspense fallback={<PageFallback />}>
                <ComingSoonPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
      </Route>

      {/* 8. Shared Not Built Yet for unmatched marketing buttons */}
      <Route path="/not-built-yet" element={<NotBuiltYetPage />} />

      {/* 9. 404 Catch-All */}
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  )
}

export default AppRoutes
