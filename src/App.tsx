import { useEffect } from 'react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider } from '@/src/contexts/AuthContext';
import { Layout } from '@/src/components/layout/Layout';
import { ProtectedRoute } from '@/src/components/auth/ProtectedRoute';
import { HomePage } from '@/src/pages/HomePage';
import { ExplorePage } from '@/src/pages/ExplorePage';
import { UmkmDetailPage } from '@/src/pages/UmkmDetailPage';
import { LoginPage } from '@/src/pages/LoginPage';
import { RegisterPage } from '@/src/pages/RegisterPage';
import { ProfilePage } from '@/src/pages/ProfilePage';
import { CustomerDashboardPage } from '@/src/pages/CustomerDashboardPage';
import { DriverDashboardPage } from '@/src/pages/DriverDashboardPage';
import { DriverCommissionPage } from '@/src/pages/DriverCommissionPage';
import { OwnerDashboardPage } from '@/src/pages/OwnerDashboardPage';
import { AdminDashboardPage } from '@/src/pages/AdminDashboardPage';
import { ShippingCalculatorPage } from '@/src/pages/ShippingCalculatorPage';
import { JastipCustomPage } from '@/src/pages/JastipCustomPage';
import { NotFoundPage } from '@/src/pages/NotFoundPage';

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <ScrollToTop />
        <Layout>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/jelajah" element={<ExplorePage />} />
            <Route path="/umkm/:slug" element={<UmkmDetailPage />} />
            <Route path="/pesan" element={<ShippingCalculatorPage />} />
            <Route path="/ongkir" element={<ShippingCalculatorPage />} />
            <Route path="/jastip" element={<JastipCustomPage />} />
            <Route path="/masuk" element={<LoginPage />} />
            <Route path="/daftar" element={<RegisterPage />} />
            <Route
              path="/profil"
              element={
                <ProtectedRoute>
                  <ProfilePage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/pelanggan"
              element={
                <ProtectedRoute allowedRoles={['customer', 'admin']}>
                  <CustomerDashboardPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/kelola-umkm"
              element={
                <ProtectedRoute allowedRoles={['umkm_owner', 'admin']}>
                  <OwnerDashboardPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/driver"
              element={
                <ProtectedRoute allowedRoles={['driver', 'admin']}>
                  <DriverDashboardPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/driver/setoran"
              element={
                <ProtectedRoute allowedRoles={['driver', 'admin']}>
                  <DriverCommissionPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin"
              element={
                <ProtectedRoute allowedRoles={['admin']}>
                  <AdminDashboardPage initialTab="ringkasan" />
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin/moderasi"
              element={
                <ProtectedRoute allowedRoles={['admin']}>
                  <AdminDashboardPage initialTab="umkm" />
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin/setoran"
              element={
                <ProtectedRoute allowedRoles={['admin']}>
                  <AdminDashboardPage initialTab="setoran" />
                </ProtectedRoute>
              }
            />
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </Layout>
      </BrowserRouter>
    </AuthProvider>
  );
}
