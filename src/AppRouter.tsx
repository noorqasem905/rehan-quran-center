import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import App from './App.tsx';
import ParentDashboard from './parent/ParentDashboard.tsx';
import ParentLogin from './parent/ParentLogin.tsx';
import ProtectedRoute from './parent/ProtectedRoute.tsx';

export default function AppRouter() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/parent-login" element={<ParentLogin />} />
        <Route
          path="/parent-dashboard"
          element={(
            <ProtectedRoute>
              <ParentDashboard />
            </ProtectedRoute>
          )}
        />
        <Route path="/" element={<App />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
