import { BrowserRouter, Routes, Route } from 'react-router-dom'
import LandingPage from './pages/LandingPage'
import AuthPage from './pages/AuthPage'
import DashboardPage from './pages/DashboardPage'
import RepoAnalysisPage from './pages/RepoAnalysisPage'
import NotFoundPage from './pages/NotFoundPage'
import SharedProjectPage from './pages/SharedProjectPage'
import ProtectedRoute from './routes/ProtectedRoute'
import PublicRoute from './routes/PublicRoute'
import { AuthProvider } from './auth/AuthProvider'
import BillingPage from './pages/BillingPage'

function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route
            path="/"
            element={
              <PublicRoute>
                <LandingPage />
              </PublicRoute>
            }
          />
          <Route
            path="/auth"
            element={
              <PublicRoute>
                <AuthPage />
              </PublicRoute>
            }
          />
          <Route
            path="/dashboard"
            element={
              <ProtectedRoute>
                <DashboardPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/billing"
            element={<ProtectedRoute><BillingPage /></ProtectedRoute>}
          />
          <Route
            path="/dashboard/repo/:id"
            element={
              <ProtectedRoute>
                <RepoAnalysisPage />
              </ProtectedRoute>
            }
          />
          <Route path="/shared/analysis/:token" element={<RepoAnalysisPage />} />
          <Route path="/shared/project/:token" element={<SharedProjectPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  )
}

export default App
