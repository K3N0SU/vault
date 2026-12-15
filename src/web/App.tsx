import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './auth';
import { Layout } from './Layout';
import { Loading } from './ui';
import { LoginPage, RegisterPage, ForgotPage, ResetPage } from './pages/AuthPages';
import { SharedView } from './pages/SharedView';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const Accounts = lazy(() => import('./pages/Accounts'));
const AccountDetail = lazy(() => import('./pages/AccountDetail'));
const Investments = lazy(() => import('./pages/Investments'));
const CashFlow = lazy(() => import('./pages/CashFlow'));
const Rebalance = lazy(() => import('./pages/Rebalance'));
const ImportPage = lazy(() => import('./pages/Import'));
const Security = lazy(() => import('./pages/Security'));
const Admin = lazy(() => import('./pages/Admin'));
const Risk = lazy(() => import('./pages/Risk'));
const TaxLots = lazy(() => import('./pages/TaxLots'));
const Planner = lazy(() => import('./pages/Planner'));
const Budgets = lazy(() => import('./pages/Budgets'));
const Ledger = lazy(() => import('./pages/Ledger'));
const Connections = lazy(() => import('./pages/Connections'));

function Protected() {
  const { user, mfaPending, loading } = useAuth();
  const loc = useLocation();
  if (loading) return null;
  if (!user || mfaPending) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  const home = user.role === 'admin' ? <Navigate to="/admin" replace /> : <Dashboard />;
  return (
    <Layout>
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/" element={home} />
          <Route path="/accounts" element={<Accounts />} />
          <Route path="/accounts/:id" element={<AccountDetail />} />
          <Route path="/investments" element={<Investments />} />
          <Route path="/cashflow" element={<CashFlow />} />
          <Route path="/budgets" element={<Budgets />} />
          <Route path="/risk" element={<Risk />} />
          <Route path="/tax-lots" element={<TaxLots />} />
          <Route path="/rebalance" element={<Rebalance />} />
          <Route path="/planner" element={<Planner />} />
          <Route path="/import" element={<ImportPage />} />
          <Route path="/connections" element={<Connections />} />
          <Route path="/ledger" element={<Ledger />} />
          <Route path="/security" element={<Security />} />
          <Route path="/admin" element={<Admin />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </Layout>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/forgot-password" element={<ForgotPage />} />
      <Route path="/reset-password" element={<ResetPage />} />
      <Route path="/shared/*" element={<SharedView />} />
      <Route path="/*" element={<Protected />} />
    </Routes>
  );
}
