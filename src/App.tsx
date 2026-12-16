/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Info, Loader2, X } from 'lucide-react';
import {
  SellerPlatformProvider,
  useSellerPlatform,
} from './context/SellerPlatformContext';
import { LandingPage } from './pages/LandingPage';
import { AuthPage } from './pages/AuthPage';
import { RegisterPage } from './pages/RegisterPage';
import { SellerWorkspacePage } from './pages/SellerWorkspacePage';
import { AdminPanelPage } from './pages/AdminPanelPage';
import { LegalDocumentPage } from './pages/LegalDocumentPage';

const RequireVerifiedSeller: React.FC<{ children: React.ReactElement }> = ({
  children,
}) => {
  const { currentSeller, isAuthLoading } = useSellerPlatform();

  if (isAuthLoading) {
    return (
      <div className="min-h-screen bg-[#F8F9FA] flex flex-col items-center justify-center gap-3 text-[#5F6368]">
        <Loader2 className="w-6 h-6 text-[#1A73E8] animate-spin" />
        <p className="text-sm font-medium">Loading your Clickbarry Seller workspace...</p>
      </div>
    );
  }
  if (!currentSeller) {
    return <Navigate to="/auth" replace />;
  }
  if (!currentSeller.isActivated) {
    return <Navigate to="/register" replace />;
  }
  return children;
};

function ClickbarryShell() {
  const { notice, dismissNotice } = useSellerPlatform();
  const location = useLocation();
  const isAdminQuery =
    new URLSearchParams(location.search).get('page')?.toLowerCase() === 'admin';

  return (
    <div className="min-h-screen bg-white text-[#202124] relative">
      {/* Subtle Google Material Snackbar */}
      {notice && (
        <div
          className="fixed bottom-5 right-5 z-50 max-w-sm"
          role="status"
          aria-live="polite"
        >
          <div className="flex items-center gap-2.5 px-4 py-3 rounded-xl bg-[#202124] text-white shadow-[0_6px_20px_rgba(32,33,36,0.28)] text-xs font-medium">
            {notice.type === 'success' && (
              <CheckCircle2 className="w-4 h-4 text-[#81C995] shrink-0" />
            )}
            {notice.type === 'error' && (
              <AlertCircle className="w-4 h-4 text-[#F28B82] shrink-0" />
            )}
            {notice.type === 'info' && (
              <Info className="w-4 h-4 text-[#8AB4F8] shrink-0" />
            )}
            <span className="leading-snug">{notice.message}</span>
            <button
              type="button"
              onClick={dismissNotice}
              aria-label="Dismiss notification"
              className="ml-1 text-[#BDC1C6] hover:text-white p-0.5 rounded cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {isAdminQuery ? (
        <AdminPanelPage />
      ) : (
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/auth" element={<AuthPage initialView="choose" />} />
          <Route path="/login" element={<AuthPage initialView="login" />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/signup" element={<RegisterPage />} />
          <Route path="/admin" element={<AdminPanelPage />} />
          <Route path="/terms" element={<LegalDocumentPage kind="terms" />} />
          <Route path="/privacy" element={<LegalDocumentPage kind="privacy" />} />
          <Route path="/contact" element={<LegalDocumentPage kind="contact" />} />
          <Route
            path="/dashboard"
            element={
              <RequireVerifiedSeller>
                <SellerWorkspacePage />
              </RequireVerifiedSeller>
            }
          />
          <Route
            path="/seller/dashboard"
            element={
              <RequireVerifiedSeller>
                <SellerWorkspacePage />
              </RequireVerifiedSeller>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      )}
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <SellerPlatformProvider>
        <ClickbarryShell />
      </SellerPlatformProvider>
    </BrowserRouter>
  );
}
