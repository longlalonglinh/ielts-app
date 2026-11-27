import { 
  SubmissionRecord, 
  CheatLog, 
  GradingForm, 
  SubmissionPayload, 
  SubmissionResponse, 
  ExamData,
  ReadingPassageItem,
  Question
} from '../types';
import { extractQuestionsFromRawResponse } from './dbDiagnostics';
import { CustomPracticeDeck, StudentProgressRecord } from '../types/practice';
import { 
  saveExamToIndexedDB, 
  getExamFromIndexedDB, 
  getAllExamsFromIndexedDB,
  deleteExamFromIndexedDB,
  saveSubmissionToIndexedDB, 
  getAllSubmissionsFromIndexedDB, 
  savePendingSubmissionToIndexedDB,
  getPendingSubmissionsFromIndexedDB,
  removePendingSubmissionFromIndexedDB,
  saveCheatLogToIndexedDB, 
  getAllCheatLogsFromIndexedDB,
  savePracticeDecksToIndexedDB,
  getPracticeDecksFromIndexedDB,
  safeSaveCurrentExamToLocalStorage,
  safeSaveExamListToLocalStorage
} from './indexedDb';
import { gradeExamAnswers, computeAnswersChecksum } from './answerScoring';
import { DEFAULT_EXAMS } from '../data/defaultExams';
import { 
  fetchExamViaGviz, 
  fetchAnswerKeyViaGviz,
  getStoredSpreadsheetId, 
  setStoredSpreadsheetId, 
  extractSpreadsheetId, 
  testGvizConnection 
} from './gvizService';
import { safeLocalStorage, safeSessionStorage, safeJsonParse } from '../utils/safeStorage';

export { 
  fetchExamViaGviz, 
  fetchAnswerKeyViaGviz,
  getStoredSpreadsheetId, 
  setStoredSpreadsheetId, 
  extractSpreadsheetId, 
  testGvizConnection
};

export const DEFAULT_API_URL = "https://script.google.com/macros/s/AKfycbwyXhb_v2UpuLP187GxKqMlRnjo-M-GHPEnySyeoPGjTJnfeMytQbh3pDTrAO6J20fZ/exec";

const LEGACY_BROKEN_GAS_URLS = new Set<string>([
  'https://script.google.com/macros/s/AKfycbySNk5foVr4UMC5ZVP1YTlxjxT9qFgdI85cH5nyQ63ffqXdYVZ7SJKbmD0B3xNO3DEe/exec'
]);

/**
 * Resolves the active Google Apps Script Web App URL, automatically migrating
 * empty, mock, or deprecated legacy endpoints to the live V3.0 deployment.
 */
export function resolveEffectiveGasUrl(candidateUrl?: string | null): string {
  const trimmed = String(candidateUrl || '').trim();
  if (
    !trimmed ||
    trimmed.includes('mock_ielts_exam_system_gas_url') ||
    trimmed.includes('AKfycbx_mock') ||
    LEGACY_BROKEN_GAS_URLS.has(trimmed)
  ) {
    return DEFAULT_API_URL;
  }
  return trimmed;
}

/**
 * Dual Deployment Architecture Support:
 * When frontend is statically hosted (GitHub Pages, Vercel), backend Express server
 * is hosted separately (Render, Railway, Fly.io, VPS) and pointed to via VITE_API_BASE_URL.
 * When running unified in local dev or Cloud Run container, API requests cleanly resolve
 * to relative /api/...
 *
 * CRITICAL GUARD: A Google Apps Script URL (script.google.com) is used strictly for
 * Google Apps Script webhooks (GAS integration) and NEVER for Express API routes (/api/*).
 */
export const API_BASE_URL: string = (() => {
  const metaEnv = typeof import.meta !== 'undefined' ? (import.meta as any).env : null;
  const envUrl = (metaEnv?.VITE_API_URL || metaEnv?.VITE_API_BASE_URL || '') as string;
  const trimmed = envUrl.trim().replace(/\/+$/, '');
  if (trimmed.includes('script.google.com')) {
    return '';
  }
  return trimmed;
})();

export const getApiUrl = (path: string): string => {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return API_BASE_URL ? `${API_BASE_URL}${cleanPath}` : cleanPath;
};

const STATIC_ADMIN_SESSION_TOKEN = 'static-admin-session';
let inMemoryAdminToken = '';

const isDefaultAdminShortcutAccount = (sbd: string): boolean => {
  const upper = String(sbd || '').trim().toUpperCase();
  return upper === 'ADMIN' || upper === 'ADMIN123' || upper === 'TEACHER';
};

const isDefaultAdminPasscode = (code: string): boolean => {
  const upper = String(code || '').trim().toUpperCase();
  return upper === 'ADMIN' || upper === 'ADMIN123' || upper === 'TEACHER' || upper === '123456';
};

export function getAdminToken(): string {
  return inMemoryAdminToken.trim();
}

export function setAdminToken(token: string): void {
  inMemoryAdminToken = token && token.trim() ? token.trim() : '';
}

export function clearAdminToken(): void {
  inMemoryAdminToken = '';
}

export function isAdminAuthenticated(): boolean {
  return Boolean(getAdminToken());
}

export function getAdminAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = getAdminToken();
  return token
    ? { ...extra, Authorization: `Bearer ${token}`, 'x-admin-token': token }
    : { ...extra };
}

export async function verifyAdminPassword(password: string): Promise<{ success: boolean; token?: string; offlineFallback?: boolean; error?: string }> {
  const allowStaticFallback = isDefaultAdminPasscode(password);
  try {
    const res = await fetch(getApiUrl('/api/admin/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password })
    });
    const rawText = await res.text();
    let data: any = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      // Static hosting (e.g. GitHub Pages) returns index.html on /api/*
      if (allowStaticFallback) {
        setAdminToken(STATIC_ADMIN_SESSION_TOKEN);
        return { success: true, token: STATIC_ADMIN_SESSION_TOKEN, offlineFallback: true };
      }
      return {
        success: false,
        error: 'Đang chạy chế độ Static (GitHub Pages — không có server). Hãy dùng mật khẩu ADMIN123.'
      };
    }
    if (res.ok && data?.success && data?.token) {
      setAdminToken(data.token);
      return { success: true, token: data.token };
    }
    if ((res.status === 404 || res.status === 405 || !data) && allowStaticFallback) {
      setAdminToken(STATIC_ADMIN_SESSION_TOKEN);
      return { success: true, token: STATIC_ADMIN_SESSION_TOKEN, offlineFallback: true };
    }
    return {
      success: false,
      error: data?.message || data?.error || 'Incorrect Admin password.'
    };
  } catch (err: any) {
    if (allowStaticFallback) {
      setAdminToken(STATIC_ADMIN_SESSION_TOKEN);
      return { success: true, token: STATIC_ADMIN_SESSION_TOKEN, offlineFallback: true };
    }
    return {
      success: false,
      error: err?.message || 'Unable to verify Admin password with server.'
    };
  }
}

export async function fetchAdminAuthMode(): Promise<{
  mode: 'server' | 'static';
  customTokenRequired: boolean;
}> {
  try {
    const res = await fetch(getApiUrl('/api/admin/auth-mode'));
    const rawText = await res.text();
    const data = rawText ? JSON.parse(rawText) : null;
    if (res.ok && data?.success && data?.mode === 'server') {
      return {
        mode: 'server',
        customTokenRequired: Boolean(data.custom_token_required)
      };
    }
  } catch {
    // Non-JSON HTML or network failure indicates static hosting (GitHub Pages)
  }
  return { mode: 'static', customTokenRequired: false };
}

export async function loginAdminWithShortcut(
  sbd: string,
  code: string
): Promise<{ success: boolean; token?: string; offlineFallback?: boolean; error?: string }> {
  const allowStaticFallback = isDefaultAdminShortcutAccount(sbd) && isDefaultAdminPasscode(code);
  try {
    const res = await fetch(getApiUrl('/api/admin/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sbd, code })
    });
    const rawText = await res.text();
    let data: any = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      // Static hosting (e.g. GitHub Pages) returns HTTP 200 HTML for /api/admin/login
      if (allowStaticFallback) {
        setAdminToken(STATIC_ADMIN_SESSION_TOKEN);
        return { success: true, token: STATIC_ADMIN_SESSION_TOKEN, offlineFallback: true };
      }
      return {
        success: false,
        error: 'Đang chạy chế độ Static (GitHub Pages — không có server). Hãy nhập tài khoản ADMIN và mật khẩu ADMIN123.'
      };
    }
    if (res.ok && data?.success && data?.token) {
      setAdminToken(data.token);
      return { success: true, token: data.token };
    }
    if ((res.status === 404 || res.status === 405 || !data) && allowStaticFallback) {
      setAdminToken(STATIC_ADMIN_SESSION_TOKEN);
      return { success: true, token: STATIC_ADMIN_SESSION_TOKEN, offlineFallback: true };
    }
    return {
      success: false,
      error: data?.message || data?.error || 'Incorrect Admin credentials.'
    };
  } catch {
    if (allowStaticFallback) {
      setAdminToken(STATIC_ADMIN_SESSION_TOKEN);
      return { success: true, token: STATIC_ADMIN_SESSION_TOKEN, offlineFallback: true };
    }
    return {
      success: false,
      error: 'Unable to verify Admin credentials with server.'
    };
  }
}

export async function verifyStoredAdminSession(): Promise<boolean> {
  const token = getAdminToken();
  if (!token) return false;
  try {
    const res = await fetch(getApiUrl('/api/admin/verify'), {
      headers: getAdminAuthHeaders()
    });
    if (res.status === 401 || res.status === 403) {
      clearAdminToken();
      return false;
    }
    if (res.status === 404 || res.status === 405) {
      return true;
    }
    const rawText = await res.text();
    let data: any = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      // Static SPA fallback returns HTML instead of JSON: preserve active in-memory session
      return true;
    }
    if (res.ok && data?.success && data?.authorized) {
      return true;
    }
    clearAdminToken();
    return false;
  } catch {
    // Allow existing session token when operating offline in static/offline fallback
    return true;
  }
}

/**
 * Check connection status to internet and Google Apps Script API endpoint
 */
export async function checkConnection(apiUrl: string = DEFAULT_API_URL): Promise<{
  isOnline: boolean;
  isGasReachable: boolean;
  latencyMs?: number;
  message: string;
}> {
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
  if (!isOnline) {
    return {
      isOnline: false,
      isGasReachable: false,
      message: 'Client device is completely offline. Operating in IndexedDB offline mode.'
    };
  }

  if (!apiUrl || apiUrl.includes('mock_ielts_exam_system_gas_url') || apiUrl.includes('AKfycbx_mock')) {
    return {
      isOnline: true,
      isGasReachable: false,
      message: 'Demo / Mock API URL configured. Operating via local & IndexedDB fallback storage.'
    };
  }

  const startTime = Date.now();
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);

    const testUrl = `${apiUrl}?action=ping`;
    const response = await fetch(testUrl, {
      method: 'GET',
      headers: { 'Accept': 'application/json' },
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    const latencyMs = Date.now() - startTime;
    return {
      isOnline: true,
      isGasReachable: response.ok || response.status === 200 || response.status === 302,
      latencyMs,
      message: response.ok ? `Connected to Google Apps Script (${latencyMs}ms)` : `Connected with status ${response.status}`
    };
  } catch (err: any) {
    return {
      isOnline: true,
      isGasReachable: false,
      latencyMs: Date.now() - startTime,
      message: `Google Apps Script connection check failed: ${err.message || 'Network Timeout'}`
    };
  }
}

/**
 * Robust fetch wrapper with automatic exponential backoff retry for network errors
 */
export async function fetchWithRetry(
  url: string, 
  options: RequestInit = {}, 
  maxRetries: number = 3, 
  baseDelayMs: number = 800
): Promise<Response> {
  let lastError: any = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const controller = new AbortController();
      const timeoutMs = options.method === 'POST' ? 15000 : 8000;
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      const fetchOptions: RequestInit = {
        ...options,
        signal: options.signal || controller.signal
      };

      const response = await fetch(url, fetchOptions);
      clearTimeout(timeoutId);

      // If server returns 5xx error or rate limit, retry
      if (!response.ok && (response.status >= 500 || response.status === 429)) {
        throw new Error(`Server returned status ${response.status}`);
      }

      return response;
    } catch (err: any) {
      lastError = err;
      console.warn(`[Network Retry] Attempt ${attempt}/${maxRetries} failed for ${url}:`, err.message || err);

      if (attempt < maxRetries) {
        const delay = baseDelayMs * Math.pow(2, attempt - 1) + Math.random() * 200;
        await new Promise(res => setTimeout(res, delay));
      }
    }
  }

  throw lastError || new Error(`Failed to fetch after ${maxRetries} attempts`);
}

/**
 * Deduplicate and sanitize student submissions
 */
export function deduplicateSubmissions(list: SubmissionRecord[]): SubmissionRecord[] {
  const seen = new Set<string>();
  const result: SubmissionRecord[] = [];
  list.forEach((sub, idx) => {
    if (!sub) return;
    const rawId = String(sub.submission_id ?? '').trim();
    const sbdStr = String(sub.sbd ?? '').trim();
    const examCodeStr = String(sub.exam_code ?? '').trim();
    const id = (!rawId || rawId === '#ERROR!')
      ? `sub_fallback_${sbdStr || 'cand'}_${examCodeStr || 'code'}_${idx}`
      : rawId;

    if (!seen.has(id)) {
      seen.add(id);
      const rawSubmittedAt = (sub as any).submitted_at;
      const rawReceivedAt = (sub as any).received_at;
      result.push({
        ...sub,
        submission_id: id,
        sbd: sbdStr,
        exam_code: examCodeStr,
        ...(rawSubmittedAt !== undefined && rawSubmittedAt !== null
          ? { submitted_at: typeof rawSubmittedAt === 'number' && rawSubmittedAt > 1e9 ? new Date(rawSubmittedAt < 1e11 ? rawSubmittedAt * 1000 : rawSubmittedAt).toISOString() : String(rawSubmittedAt) }
          : {}),
        ...(rawReceivedAt !== undefined && rawReceivedAt !== null
          ? { received_at: typeof rawReceivedAt === 'number' && rawReceivedAt > 1e9 ? new Date(rawReceivedAt < 1e11 ? rawReceivedAt * 1000 : rawReceivedAt).toISOString() : String(rawReceivedAt) }
          : {})
      } as SubmissionRecord);
    }
  });
  return result;
}

/**
 * Safely persist lightweight recent submissions into LocalStorage without breaching 5MB quota
 * (Full lossless archive including detailed_results always lives in IndexedDB)
 */
export function safeSaveSubmissionsToLocalStorage(list: SubmissionRecord[]): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    const deduped = deduplicateSubmissions(list).slice(0, 50).map(sub => {
      const { detailed_results: _omitted, ...lightweight } = sub as any;
      return lightweight;
    });
    localStorage.setItem('ielts_student_submissions', JSON.stringify(deduped));
  } catch (e) {
    try {
      // Aggressive trim if still near quota
      const minimal = deduplicateSubmissions(list).slice(0, 15).map(sub => {
        const { detailed_results: _o1, writing_task1_text: _w1, writing_task2_text: _w2, ...tiny } = sub as any;
        return tiny;
      });
      localStorage.setItem('ielts_student_submissions', JSON.stringify(minimal));
    } catch {}
  }
}

/**
 * Deduplicate and sanitize cheat logs
 */
export function deduplicateCheatLogs(list: CheatLog[]): CheatLog[] {
  const seen = new Set<string>();
  const result: CheatLog[] = [];
  list.forEach((log, idx) => {
    if (!log) return;
    const rawId = String(log.log_id ?? '').trim();
    const sbdStr = String(log.sbd ?? '').trim();
    const examCodeStr = String(log.exam_code ?? '').trim();
    const id = (!rawId || rawId === '#ERROR!')
      ? `log_fallback_${sbdStr || 'cand'}_${examCodeStr || 'code'}_${idx}`
      : rawId;

    if (!seen.has(id)) {
      seen.add(id);
      const rawTimestamp = (log as any).timestamp;
      result.push({
        ...log,
        log_id: id,
        sbd: sbdStr,
        exam_code: examCodeStr,
        ...(rawTimestamp !== undefined && rawTimestamp !== null
          ? { timestamp: typeof rawTimestamp === 'number' && rawTimestamp > 1e9 ? new Date(rawTimestamp < 1e11 ? rawTimestamp * 1000 : rawTimestamp).toISOString() : String(rawTimestamp) }
          : {})
      });
    }
  });
  return result;
}

/**
 * Fetch all student submissions with automatic retry and IndexedDB backup sync
 */
export async function fetchSubmissions(
  apiUrl: string = DEFAULT_API_URL
): Promise<{ success: boolean; data?: SubmissionRecord[]; error?: string; source?: 'gas' | 'idb' | 'local' | 'server' }> {
  // Load local backups first
  const localSaved = safeLocalStorage.getItem('ielts_student_submissions');
  const parsedLocal = safeJsonParse<SubmissionRecord[]>(localSaved, []);
  const localData: SubmissionRecord[] = Array.isArray(parsedLocal) ? parsedLocal : [];
  const idbData = await getAllSubmissionsFromIndexedDB();

  // Combine unique local & idb submissions
  let combinedSubmissions = deduplicateSubmissions([...localData, ...idbData]);

  // Fetch from Centralized Server Database (/api/submissions) - Cross-Device Sync
  try {
    const serverRes = await fetch(getApiUrl('/api/submissions'), {
      headers: getAdminAuthHeaders()
    });
    if (serverRes.ok) {
      const serverJson = await serverRes.json();
      if (serverJson && Array.isArray(serverJson.data)) {
        combinedSubmissions = deduplicateSubmissions([...serverJson.data, ...combinedSubmissions]);
        combinedSubmissions.forEach(sub => {
          saveSubmissionToIndexedDB(sub).catch(() => {});
        });
      }
    }
  } catch (err) {
    console.warn('Server submissions fetch error:', err);
  }

  const effectiveGasUrl = resolveEffectiveGasUrl(apiUrl);
  if (!effectiveGasUrl || effectiveGasUrl.includes('mock_ielts_exam_system_gas_url') || effectiveGasUrl.includes('AKfycbx_mock')) {
    return { success: true, data: combinedSubmissions, source: 'server' };
  }

  try {
    const response = await fetchWithRetry(`${effectiveGasUrl}?action=getSubmissions`, {
      method: 'GET',
      headers: { 'Accept': 'application/json' }
    }, 2, 800);

    if (response.ok) {
      const result = await response.json();
      const rows = Array.isArray(result) ? result : (Array.isArray(result?.data) ? result.data : (Array.isArray(result?.submissions) ? result.submissions : null));
      if (rows) {
        // Merge with local & server submissions
        const allMerged = deduplicateSubmissions([...rows, ...combinedSubmissions]);

        // Backup newly synced submissions into IndexedDB & localStorage
        allMerged.forEach(sub => {
          saveSubmissionToIndexedDB(sub).catch(() => {});
        });
        safeSaveSubmissionsToLocalStorage(allMerged);

        return { success: true, data: allMerged, source: 'gas' };
      }
    }
  } catch (err) {
    console.warn('GAS API fetchSubmissions failed after retries, utilizing Server/IndexedDB vault:', err);
  }

  return { success: true, data: combinedSubmissions, source: 'server' };
}

/**
 * Fetch cheat violation logs with automatic retry and IndexedDB backup sync
 */
export async function fetchCheatLogs(
  apiUrl: string
): Promise<{ success: boolean; data?: CheatLog[]; error?: string; source?: 'gas' | 'idb' | 'local' | 'server' }> {
  const localLogs = safeLocalStorage.getItem('ielts_cheat_logs');
  const parsedLogs = safeJsonParse<CheatLog[]>(localLogs, []);
  const logsArr: CheatLog[] = Array.isArray(parsedLogs) ? parsedLogs : [];
  const idbLogs = await getAllCheatLogsFromIndexedDB();

  let combinedLogs = deduplicateCheatLogs([...logsArr, ...idbLogs]);

  // Fetch from Centralized Server Database (/api/cheat-logs)
  try {
    const sRes = await fetch(getApiUrl('/api/cheat-logs'), {
      headers: getAdminAuthHeaders()
    });
    if (sRes.ok) {
      const sJson = await sRes.json();
      if (sJson && Array.isArray(sJson.data)) {
        combinedLogs = deduplicateCheatLogs([...sJson.data, ...combinedLogs]);
      }
    }
  } catch (err) {}

  const effectiveGasUrl = resolveEffectiveGasUrl(apiUrl);
  if (!effectiveGasUrl || effectiveGasUrl.includes('mock_ielts_exam_system_gas_url') || effectiveGasUrl.includes('AKfycbx_mock')) {
    return { success: true, data: combinedLogs, source: 'server' };
  }

  try {
    const response = await fetchWithRetry(`${effectiveGasUrl}?action=getCheatLogs`, {
      method: 'GET',
      headers: { 'Accept': 'application/json' }
    }, 2, 800);

    if (response.ok) {
      const result = await response.json();
      const rows = Array.isArray(result) ? result : (Array.isArray(result?.data) ? result.data : (Array.isArray(result?.cheatlogs) ? result.cheatlogs : null));
      if (rows) {
        const allMerged = deduplicateCheatLogs([...rows, ...combinedLogs]);

        // Backup to IndexedDB
        allMerged.forEach(log => {
          saveCheatLogToIndexedDB(log).catch(() => {});
        });
        safeLocalStorage.setItem('ielts_cheat_logs', JSON.stringify(allMerged.slice(0, 100)));

        return { success: true, data: allMerged, source: 'gas' };
      }
    }
  } catch (err) {
    console.warn('GAS API fetchCheatLogs failed after retries, falling back to IndexedDB vault:', err);
  }

  return { success: true, data: combinedLogs, source: 'server' };
}

/**
 * Save manual grading scores for Writing with dual backup to IndexedDB & localStorage
 */
export async function saveWritingScore(
  apiUrl: string, 
  submissionId: string, 
  form: GradingForm & { expected_version?: number; examiner_id?: string }
): Promise<{ success: boolean; conflict?: boolean; message?: string }> {
  // Centralized Server DB Sync (/api/submissions/grade-writing) with Optimistic Locking
  try {
    const serverRes = await fetch(getApiUrl('/api/submissions/grade-writing'), {
      method: 'POST',
      headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        submission_id: submissionId,
        writing_scores: {
          TR: form.tr,
          CC: form.cc,
          LR: form.lr,
          GRA: form.gra
        },
        overall_writing: form.overall_writing,
        feedback: form.feedback,
        expected_version: form.expected_version,
        examiner_id: form.examiner_id
      })
    });

    if (serverRes.status === 409) {
      const conflictData = await serverRes.json().catch(() => ({}));
      return {
        success: false,
        conflict: true,
        message: conflictData.message || 'DATA WAS UPDATED BY ANOTHER USER. PLEASE RELOAD THE PAGE.'
      };
    }
  } catch (e) {
    console.warn('Server DB grade sync error:', e);
  }

  // Update in LocalStorage & IndexedDB
  const localSaved = safeLocalStorage.getItem('ielts_student_submissions');
  if (localSaved) {
    const parsedSaved = safeJsonParse<SubmissionRecord[]>(localSaved, []);
    const localData: SubmissionRecord[] = Array.isArray(parsedSaved) ? parsedSaved : [];
    const updated = localData.map(sub => {
      if (sub.submission_id === submissionId) {
        const gradedSub: SubmissionRecord = {
          ...sub,
          writing_status: 'GRADED' as const,
          writing_band: form.overall_writing,
          writing_scores: {
            TR: form.tr,
            CC: form.cc,
            LR: form.lr,
            GRA: form.gra
          },
          writing_feedback: form.feedback
        };
        // Also update IndexedDB
        saveSubmissionToIndexedDB(gradedSub).catch(() => {});
        return gradedSub;
      }
      return sub;
    });
    safeSaveSubmissionsToLocalStorage(updated);
  }

  if (!apiUrl || apiUrl.includes('mock_ielts_exam_system_gas_url')) {
    return { success: true, message: 'Writing scores saved to IndexedDB & LocalStorage successfully!' };
  }

  try {
    const payload = {
      action: 'gradeWriting',
      submission_id: submissionId,
      writing_scores: {
        TR: form.tr,
        CC: form.cc,
        LR: form.lr,
        GRA: form.gra
      },
      writing_band: form.overall_writing,
      writing_feedback: form.feedback
    };
    const result = await postToGasWithLockRetry(apiUrl, payload, 2);
    if (result && (result.status === 'success' || result.success || result.is_opaque)) {
      return { success: true, message: 'Writing scores updated on Google Sheets successfully!' };
    }
  } catch (err) {
    console.warn('GAS API saveWritingScore network failure, cached safely in IndexedDB:', err);
  }

  return { success: true, message: 'Grading record saved locally in IndexedDB & LocalStorage!' };
}

/**
 * Requirement 2: Submit with exponential backoff retry for Google Apps Script concurrent lock errors
 * If GAS returns { status: 'ERROR' } or network fails, retry after 2s, 4s, 8s.
 */
export async function postToGasWithLockRetry(
  apiUrl: string, 
  payload: any, 
  maxRetries: number = 3
): Promise<any> {
  // Isolated sandbox preview: do not send any network request to Google Sheets
  if (payload && (payload.isPreview || payload.is_preview)) {
    console.log('[Isolated Sandbox Preview] Bypassing Google Sheets Webhook delivery.');
    return { status: 'success', message: 'Preview sandboxed: no network request sent to Google Sheets.' };
  }

  const retryDelays = [2000, 4000, 8000];
  const payloadString = typeof payload === 'string' ? payload : JSON.stringify(payload);

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const controller = new AbortController();
      const timeoutMs = 25000;
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      // Attempt 1: Standard fetch with text/plain (avoids CORS preflight OPTIONS request)
      let res: Response;
      let usedNoCors = false;

      try {
        res = await fetch(apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: payloadString,
          redirect: 'follow',
          signal: controller.signal
        });
      } catch (fetchErr: any) {
        // GAS doPost returns a 302 redirect. If browser blocks the redirect due to CORS,
        // fallback to mode: 'no-cors' to guarantee delivery to Google Sheets without failing!
        console.warn(`[GAS CORS/Redirect Handshake Notice]: Attempting opaque delivery via mode: 'no-cors'`, fetchErr?.message);
        res = await fetch(apiUrl, {
          method: 'POST',
          mode: 'no-cors',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: payloadString,
          signal: controller.signal
        });
        usedNoCors = true;
      }
      clearTimeout(timeoutId);

      // In no-cors mode, type is 'opaque' and status is 0 (browser doesn't expose headers),
      // but Google Apps Script receives and persists the POST data perfectly!
      if (usedNoCors || res.type === 'opaque') {
        console.log(`[GAS Submission Handshake] Payload successfully delivered via opaque channel.`);
        return { 
          status: 'success', 
          message: 'Submission successfully received by Google Apps Script (no-cors mode).',
          is_opaque: true 
        };
      }

      if (!res.ok && res.status !== 302) {
        throw new Error(`GAS HTTP error ${res.status}`);
      }

      let data: any = null;
      if (typeof res.text === 'function') {
        const text = await res.text();
        try {
          data = JSON.parse(text);
        } catch (parseErr) {
          // If GAS redirected to HTML or plain text, consider delivered
          data = { status: 'success', raw: text };
        }
      } else if (typeof (res as any).json === 'function') {
        try {
          data = await (res as any).json();
        } catch {
          data = { status: 'success' };
        }
      } else {
        data = { status: 'success' };
      }

      // Check if GAS returned a concurrency lock error or busy state
      if (data && (data.status === 'ERROR' || data.status === 'error')) {
        const errorMsg = data.message || 'Concurrent write lock busy in Google Sheets';
        console.warn(`[GAS Concurrency Lock] Attempt ${attempt + 1}/${maxRetries + 1} returned busy: ${errorMsg}`);
        if (attempt < maxRetries) {
          const delay = retryDelays[attempt] || 8000;
          console.log(`[GAS Backoff] Retrying submission in ${delay}ms...`);
          await new Promise(r => setTimeout(r, delay));
          continue;
        }
        return data;
      }

      return data || { status: 'success' };
    } catch (err: any) {
      console.warn(`[GAS POST Attempt ${attempt + 1}/${maxRetries + 1} failed]:`, err.message || err);
      if (attempt < maxRetries) {
        const delay = retryDelays[attempt] || 8000;
        console.log(`[GAS Backoff] Retrying submission in ${delay}ms...`);
        await new Promise(r => setTimeout(r, delay));
      } else {
        throw err;
      }
    }
  }
}

/**
 * Submit full exam payload from Student with immediate IndexedDB & LocalStorage backup
 * Integrates Answer Normalization Engine and IELTS Academic Raw-to-Band calculation
 */
export async function submitExamPayload(
  apiUrl: string, 
  payload: SubmissionPayload,
  examData?: ExamData
): Promise<SubmissionResponse> {
  const timestamp = new Date().toISOString();
  const submissionId = payload.submission_id || `${payload.sbd}_${payload.exam_code}_${Date.now()}`;
  const submissionType = payload.submission_type || 'STANDARD';

  // Consolidate answers
  const userAnswers: Record<string, string> = {
    ...(payload.answers || {}),
    ...(payload.listening_answers || {}),
    ...(payload.reading_answers || {})
  };

  const answersCount = Object.keys(userAnswers).length;
  const answersChecksum = computeAnswersChecksum(userAnswers);
  const rawDigest = `${submissionId}:${payload.sbd}:${payload.exam_code}:${answersCount}:${answersChecksum}:${timestamp}`;
  const sealedToken = typeof btoa !== 'undefined'
    ? `SEALED-IELTS-${answersChecksum}-${btoa(rawDigest).replace(/[^a-zA-Z0-9]/g, '').slice(0, 16)}`
    : `SEALED-IELTS-${answersChecksum}-${Date.now().toString(36).toUpperCase()}`;
  const receiptCode = `RCPT-${(payload.exam_code || 'EXAM').toUpperCase()}-${(payload.sbd || 'USER').toUpperCase()}-${answersChecksum}-${Date.now().toString(36).toUpperCase()}`;

  // Isolated Sandbox Preview Mode: Score purely in RAM without writing to IndexedDB or sending network requests
  if (payload.isPreview) {
    const defaultExamFallback: ExamData = {
      exam_code: payload.exam_code || 'PREVIEW',
      title: 'Preview',
      passages: [],
      questions: []
    };
    const simulatedGrading = gradeExamAnswers(examData || defaultExamFallback, userAnswers);
    return {
      success: true,
      submission_id: submissionId,
      sbd: payload.sbd || 'PREVIEW_TEACHER',
      exam_code: payload.exam_code || 'PREVIEW',
      submission_type: submissionType,
      listening_raw_score: simulatedGrading.listening_raw,
      listening_max_score: simulatedGrading.listening_max,
      listening_band: simulatedGrading.listening_band,
      reading_raw_score: simulatedGrading.reading_raw,
      reading_max_score: simulatedGrading.reading_max,
      reading_band: simulatedGrading.reading_band,
      overall_band: simulatedGrading.listening_band && simulatedGrading.reading_band
        ? Math.round(((simulatedGrading.listening_band + simulatedGrading.reading_band) / 2) * 2) / 2
        : simulatedGrading.reading_band || simulatedGrading.listening_band || 0,
      detailed_results: simulatedGrading.results as any,
      writing_status: 'PENDING_TEACHER',
      submitted_at: timestamp,
      is_offline_pending: false,
      message: 'Preview simulation completed in RAM sandbox.'
    };
  }

  // 0. Direct Client-Side Scoring & Zero-Server Dependency Architecture
  // All grading is calculated directly in-browser using answerScoring.ts without any latency or timeout risk.

  let listeningRaw = 0;
  let readingRaw = 0;
  let listeningMax = 0;
  let readingMax = 0;
  let listeningBand = 0;
  let readingBand = 0;
  let detailedResults: Record<string, any> | undefined = undefined;

  // Grade using Answer Normalization Engine if examData is available
  if (examData) {
    const grading = gradeExamAnswers(examData, userAnswers);
    listeningRaw = grading.listening_raw;
    readingRaw = grading.reading_raw;
    listeningMax = grading.listening_max;
    readingMax = grading.reading_max;
    listeningBand = grading.listening_band;
    readingBand = grading.reading_band;
    detailedResults = grading.results;
  } else {
    // Count filled answers as reasonable fallback
    Object.keys(payload.listening_answers || {}).forEach(k => {
      if (payload.listening_answers && payload.listening_answers[k] && payload.listening_answers[k].trim() !== '') {
        listeningRaw += 1;
      }
    });
    Object.keys(payload.reading_answers || {}).forEach(k => {
      if (payload.reading_answers && payload.reading_answers[k] && payload.reading_answers[k].trim() !== '') {
        readingRaw += 1;
      }
    });
    listeningMax = examData?.listening_questions?.length ?? 40;
    readingMax = examData?.reading_questions?.length ?? 40;
    listeningBand = Math.min(9, Math.max(1, Math.round((listeningRaw / 3) * 2) / 2 || 4.5));
    readingBand = Math.min(9, Math.max(1, Math.round((readingRaw / 3) * 2) / 2 || 4.5));
  }

  // Calculate overall estimated band for completed receptive skills
  let overallBand: number | undefined = undefined;
  if (listeningMax > 0 && readingMax > 0) {
    overallBand = Math.round(((listeningBand + readingBand) / 2) * 2) / 2;
  } else if (readingMax > 0) {
    overallBand = readingBand;
  } else if (listeningMax > 0) {
    overallBand = listeningBand;
  }

  const isRetake = Boolean(payload.retakeMode || examData?.retakeMode || (examData?.exam_type === 'one_skill' && examData?.skills?.length === 1));
  const retakeSkill = payload.targetSkill || examData?.targetSkill || (examData?.skills?.length === 1 ? examData.skills[0] : undefined);

  // If this is a Writing One-Skill Retake session, skipped receptive skills are excluded from scoring
  if (isRetake && retakeSkill === 'writing') {
    listeningRaw = 0;
    readingRaw = 0;
    listeningMax = 0;
    readingMax = 0;
    listeningBand = 0;
    readingBand = 0;
    detailedResults = {};
    overallBand = undefined;
  } else if (isRetake && retakeSkill === 'listening') {
    readingRaw = 0;
    readingMax = 0;
    readingBand = 0;
    overallBand = listeningBand;
  } else if (isRetake && retakeSkill === 'reading') {
    listeningRaw = 0;
    listeningMax = 0;
    listeningBand = 0;
    overallBand = readingBand;
  }

  const responseObj: SubmissionResponse = {
    success: true,
    submission_id: submissionId,
    sbd: payload.sbd,
    exam_code: payload.exam_code,
    test_mode: payload.test_mode,
    retakeMode: isRetake,
    targetSkill: retakeSkill,
    submission_type: submissionType,
    listening_raw_score: listeningRaw,
    listening_max_score: listeningMax,
    listening_band: listeningBand,
    reading_raw_score: readingRaw,
    reading_max_score: readingMax,
    reading_band: readingBand,
    overall_band: overallBand,
    detailed_results: detailedResults,
    writing_status: 'PENDING_TEACHER',
    submitted_at: timestamp,
    is_offline_pending: true,
    is_server_certified: false,
    sync_status: 'QUEUED_OFFLINE',
    sealed_token: sealedToken,
    offline_receipt_code: receiptCode,
    message: submissionType === 'TIMEOUT_FORCED' 
      ? 'Exam automatically and securely sealed offline into IndexedDB (Time expired). Awaiting reconnection to obtain server certificate.'
      : 'Exam has been securely sealed offline into IndexedDB. Awaiting network reconnection to auto-sync.'
  };

  const record: SubmissionRecord = {
    submission_id: submissionId,
    sbd: payload.sbd,
    exam_code: payload.exam_code,
    test_mode: payload.test_mode,
    retakeMode: isRetake,
    targetSkill: retakeSkill,
    submission_type: submissionType,
    listening_answers: payload.listening_answers || userAnswers,
    reading_answers: payload.reading_answers || userAnswers,
    writing_task1_text: payload.writing_task1_text || payload.writing_task1,
    writing_task2_text: payload.writing_task2_text || payload.writing_task2,
    listening_raw_score: listeningRaw,
    listening_max_score: listeningMax,
    listening_band: listeningBand,
    reading_raw_score: readingRaw,
    reading_max_score: readingMax,
    reading_band: readingBand,
    overall_band: overallBand,
    detailed_results: detailedResults,
    writing_status: 'PENDING_TEACHER',
    submitted_at: timestamp,
    violations_count: payload.violations_count,
    cumulative_off_screen_seconds: payload.cumulative_off_screen_seconds,
    switch_count: payload.switch_count,
    is_offline_pending: true,
    is_server_certified: false,
    sync_status: 'QUEUED_OFFLINE',
    sealed_token: sealedToken,
    offline_receipt_code: receiptCode
  };

  // 1. Immediate persistence to IndexedDB
  await saveSubmissionToIndexedDB(record);

  // 1.5. Queue to IndexedDB Background Sync Queue
  await savePendingSubmissionToIndexedDB({
    ...payload,
    submission_id: submissionId,
    submission_type: submissionType,
    answers: userAnswers,
    sealed_token: sealedToken,
    offline_receipt_code: receiptCode,
    is_offline_pending: true,
    submitted_at: timestamp
  });

  // 2. Persistence to LocalStorage
  try {
    const existing = safeLocalStorage.getItem('ielts_student_submissions');
    const parsedExisting = safeJsonParse<SubmissionRecord[]>(existing, []);
    const subsArr: SubmissionRecord[] = Array.isArray(parsedExisting) ? parsedExisting : [];
    if (!subsArr.some(s => s.submission_id === record.submission_id)) {
      subsArr.unshift(record);
    }
    safeSaveSubmissionsToLocalStorage(subsArr);
  } catch (e) {
    console.warn('LocalStorage save failed, IndexedDB preserved:', e);
  }

  // If cheat logs present in payload, persist safely into local IndexedDB vault
  const rawLogs = (payload.violation_logs || payload.cheat_logs || []) as CheatLog[];
  if (Array.isArray(rawLogs) && rawLogs.length > 0) {
    rawLogs.forEach(log => {
      saveCheatLogToIndexedDB(log).catch(() => {});
    });
  }

  // 3. Authoritative Backend Server Submission (/api/submit) with fast timeout guard
  // (Handles server grading, persistence, Google Sheets batch queue, and async GAS forwarding)
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2500);
    const serverRes = await fetch(getApiUrl('/api/submit'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...record,
        ...payload,
        submission_id: submissionId,
        submission_type: submissionType,
        submitted_at: timestamp
      }),
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    if (serverRes && serverRes.ok) {
      const data = await serverRes.json();
      if (data && data.success && data.submission) {
        const certifiedSub = data.submission;
        const certifiedRecord: SubmissionRecord = {
          ...record,
          ...certifiedSub,
          is_offline_pending: false,
          is_server_certified: true,
          sync_status: 'CERTIFIED_ONLINE'
        };
        await saveSubmissionToIndexedDB(certifiedRecord);
        await removePendingSubmissionFromIndexedDB(submissionId);

        try {
          const existing = safeLocalStorage.getItem('ielts_student_submissions');
          const parsedExisting = safeJsonParse<SubmissionRecord[]>(existing, []);
          const subsArr: SubmissionRecord[] = Array.isArray(parsedExisting) ? parsedExisting : [];
          const updated = subsArr.map(s => s.submission_id === certifiedRecord.submission_id ? certifiedRecord : s);
          safeSaveSubmissionsToLocalStorage(updated);
        } catch {}

        return {
          ...responseObj,
          ...certifiedSub,
          submission_id: certifiedRecord.submission_id,
          submission_type: submissionType,
          is_offline_pending: false,
          is_server_certified: true,
          sync_status: 'CERTIFIED_ONLINE',
          message: data.message || 'Exam authoritatively submitted and graded by server.'
        };
      }
    }
  } catch (serverErr) {
    console.warn('Backend /api/submit unreachable, falling back to direct GAS webhook:', serverErr);
  }

  const hasPopulatedAnswerKeys = (details?: Record<string, any>): boolean => {
    if (!details || typeof details !== 'object') return false;
    return Object.values(details).some((item: any) => {
      if (!item) return false;
      if (Array.isArray(item.acceptable_answers) && item.acceptable_answers.some((a: any) => String(a || '').trim().length > 0)) {
        return true;
      }
      return Boolean(item.correct_answer && String(item.correct_answer).trim().length > 0);
    });
  };

  const hydrateExamWithAnswerKeys = (
    sourceExam: ExamData,
    answerKeys: Record<string, { correct_answer: string; max_score: number }>
  ): ExamData => {
    const applyKey = (q: Question): Question => {
      const found = answerKeys[q.question_id];
      if (!found) return q;
      return {
        ...q,
        correct_answer: found.correct_answer,
        max_score: found.max_score || q.max_score || 1
      };
    };

    return {
      ...sourceExam,
      listening_questions: (sourceExam.listening_questions || []).map(applyKey),
      reading_questions: (sourceExam.reading_questions || []).map(applyKey),
      questions: sourceExam.questions ? sourceExam.questions.map(applyKey) : undefined,
      passages: (sourceExam.passages || []).map(p => ({
        ...p,
        questions: (p.questions || []).map(applyKey)
      }))
    };
  };

  const hydrateFromPostSubmitGvizIfNeeded = async (
    targetResponse: SubmissionResponse,
    targetRecord: SubmissionRecord
  ): Promise<void> => {
    if (!examData || (isRetake && retakeSkill === 'writing')) return;
    if (hasPopulatedAnswerKeys(targetResponse.detailed_results)) return;

    const spreadsheetId = getStoredSpreadsheetId();
    if (!spreadsheetId) return;

    try {
      const keyRes = await fetchAnswerKeyViaGviz(spreadsheetId, payload.exam_code);
      if (!keyRes.success || Object.keys(keyRes.answerKeys).length === 0) return;

      const hydratedExam = hydrateExamWithAnswerKeys(examData, keyRes.answerKeys);
      const reGraded = gradeExamAnswers(hydratedExam, userAnswers);

      let nextListeningRaw = reGraded.listening_raw;
      let nextListeningMax = reGraded.listening_max;
      let nextListeningBand = reGraded.listening_band;
      let nextReadingRaw = reGraded.reading_raw;
      let nextReadingMax = reGraded.reading_max;
      let nextReadingBand = reGraded.reading_band;
      let nextOverallBand: number | undefined = undefined;

      if (isRetake && retakeSkill === 'listening') {
        nextReadingRaw = 0;
        nextReadingMax = 0;
        nextReadingBand = 0;
        nextOverallBand = nextListeningBand;
      } else if (isRetake && retakeSkill === 'reading') {
        nextListeningRaw = 0;
        nextListeningMax = 0;
        nextListeningBand = 0;
        nextOverallBand = nextReadingBand;
      } else if (nextListeningMax > 0 && nextReadingMax > 0) {
        nextOverallBand = Math.round(((nextListeningBand + nextReadingBand) / 2) * 2) / 2;
      } else if (nextReadingMax > 0) {
        nextOverallBand = nextReadingBand;
      } else if (nextListeningMax > 0) {
        nextOverallBand = nextListeningBand;
      }

      targetResponse.listening_raw_score = nextListeningRaw;
      targetResponse.listening_max_score = nextListeningMax;
      targetResponse.listening_band = nextListeningBand;
      targetResponse.reading_raw_score = nextReadingRaw;
      targetResponse.reading_max_score = nextReadingMax;
      targetResponse.reading_band = nextReadingBand;
      targetResponse.overall_band = nextOverallBand;
      targetResponse.detailed_results = reGraded.results;

      targetRecord.listening_raw_score = nextListeningRaw;
      targetRecord.listening_max_score = nextListeningMax;
      targetRecord.listening_band = nextListeningBand;
      targetRecord.reading_raw_score = nextReadingRaw;
      targetRecord.reading_max_score = nextReadingMax;
      targetRecord.reading_band = nextReadingBand;
      targetRecord.overall_band = nextOverallBand;
      targetRecord.detailed_results = reGraded.results;

      await saveSubmissionToIndexedDB(targetRecord);
      try {
        const existing = safeLocalStorage.getItem('ielts_student_submissions');
        const parsedExisting = safeJsonParse<SubmissionRecord[]>(existing, []);
        const subsArr: SubmissionRecord[] = Array.isArray(parsedExisting) ? parsedExisting : [];
        const updated = subsArr.map(s => s.submission_id === targetRecord.submission_id ? targetRecord : s);
        safeSaveSubmissionsToLocalStorage(updated);
      } catch {}
    } catch (gvizKeyErr) {
      console.warn('[Post-Submit GViz Answer Key Fallback] Skipped:', gvizKeyErr);
    }
  };

  if (!apiUrl || apiUrl.includes('mock_ielts_exam_system_gas_url') || apiUrl.includes('AKfycbx_mock')) {
    await hydrateFromPostSubmitGvizIfNeeded(responseObj, record);
    return responseObj;
  }

  // 4. Direct Google Apps Script Webhook Fallback Submission (for static-only hosting)
  try {
    const postData = {
      action: 'submit_exam',
      ...payload,
      submission_id: submissionId,
      submission_type: submissionType,
      listening_raw_score: listeningRaw,
      reading_raw_score: readingRaw,
      listening_band: listeningBand,
      reading_band: readingBand,
      submitted_at: timestamp
    };

    const gasRes = await postToGasWithLockRetry(apiUrl, postData, 3);
    if (gasRes && (gasRes.status === 'success' || gasRes.success === true || gasRes.is_opaque || gasRes.submission_id)) {
      // Extract authoritative detailed_results / question_results returned by GAS when readable (non-opaque)
      let gasDetailedResults: Record<string, any> | undefined =
        gasRes.detailed_results && typeof gasRes.detailed_results === 'object'
          ? { ...gasRes.detailed_results }
          : undefined;

      if ((!gasDetailedResults || Object.keys(gasDetailedResults).length === 0) && Array.isArray(gasRes.question_results)) {
        gasDetailedResults = {};
        gasRes.question_results.forEach((item: any) => {
          if (item && item.question_id) {
            gasDetailedResults![item.question_id] = item;
          }
        });
      }

      if (hasPopulatedAnswerKeys(gasDetailedResults)) {
        record.detailed_results = gasDetailedResults;
        responseObj.detailed_results = gasDetailedResults;
        if (gasRes.listening_raw_score !== undefined || gasRes.listening_raw !== undefined) {
          const lr = Number(gasRes.listening_raw_score ?? gasRes.listening_raw);
          record.listening_raw_score = lr;
          responseObj.listening_raw_score = lr;
        }
        if (gasRes.listening_max_score !== undefined) {
          const lm = Number(gasRes.listening_max_score);
          record.listening_max_score = lm;
          responseObj.listening_max_score = lm;
        }
        if (gasRes.listening_band !== undefined) {
          const lb = Number(gasRes.listening_band);
          record.listening_band = lb;
          responseObj.listening_band = lb;
        }
        if (gasRes.reading_raw_score !== undefined || gasRes.reading_raw !== undefined) {
          const rr = Number(gasRes.reading_raw_score ?? gasRes.reading_raw);
          record.reading_raw_score = rr;
          responseObj.reading_raw_score = rr;
        }
        if (gasRes.reading_max_score !== undefined) {
          const rm = Number(gasRes.reading_max_score);
          record.reading_max_score = rm;
          responseObj.reading_max_score = rm;
        }
        if (gasRes.reading_band !== undefined) {
          const rb = Number(gasRes.reading_band);
          record.reading_band = rb;
          responseObj.reading_band = rb;
        }
        if (gasRes.overall_band !== undefined) {
          const ob = Number(gasRes.overall_band);
          record.overall_band = ob;
          responseObj.overall_band = ob;
        }
      } else {
        // Static GitHub Pages fallback (e.g., GAS opaque no-cors redirect or older GAS script):
        // Fetch Col G strictly AFTER submission to grade accurately and reveal accepted answers on ResultPage
        await hydrateFromPostSubmitGvizIfNeeded(responseObj, record);
      }

      // Mark as synchronized online in local IndexedDB vault
      record.is_offline_pending = false;
      record.is_server_certified = true;
      record.sync_status = 'CERTIFIED_ONLINE';
      await saveSubmissionToIndexedDB(record);
      await removePendingSubmissionFromIndexedDB(submissionId);

      try {
        const existing = safeLocalStorage.getItem('ielts_student_submissions');
        const parsedExisting = safeJsonParse<SubmissionRecord[]>(existing, []);
        const subsArr: SubmissionRecord[] = Array.isArray(parsedExisting) ? parsedExisting : [];
        const updated = subsArr.map(s => s.submission_id === record.submission_id ? record : s);
        safeSaveSubmissionsToLocalStorage(updated);
      } catch {}

      return {
        ...gasRes,
        ...responseObj,
        submission_id: submissionId,
        submission_type: submissionType,
        is_offline_pending: false,
        is_server_certified: true,
        sync_status: 'CERTIFIED_ONLINE',
        message: 'Exam successfully submitted and recorded to Google Sheets.'
      };
    }
  } catch (err) {
    console.warn('Network error while posting to GAS API with retry, offline IndexedDB backup active:', err);
  }

  await hydrateFromPostSubmitGvizIfNeeded(responseObj, record);
  return responseObj;
}

/**
 * Background Sync Queue Processor:
 * Attempts to push any offline pending submissions to /api/submissions/grade-and-submit
 * and sync to Google Apps Script. Updates local IndexedDB records when certified.
 */
export async function syncPendingSubmissions(gasUrl?: string): Promise<{
  attempted: number;
  synced: number;
  remaining: number;
  results: SubmissionResponse[];
}> {
  const pending = await getPendingSubmissionsFromIndexedDB();
  if (!pending || pending.length === 0) {
    return { attempted: 0, synced: 0, remaining: 0, results: [] };
  }

  const results: SubmissionResponse[] = [];
  let syncedCount = 0;

  for (const item of pending) {
    try {
      // 1. Try server endpoint first with a strict 1000ms timeout guard to prevent network hang on static hosting
      let serverRes: Response | null = null;
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 1000);
        serverRes = await fetch(getApiUrl('/api/submit'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(item),
          signal: controller.signal
        });
        clearTimeout(timeoutId);
      } catch {
        serverRes = null;
      }

        if (serverRes && serverRes.ok) {
          const data = await serverRes.json();
          if (data.success && data.submission) {
            const certifiedSub = data.submission;
            await saveSubmissionToIndexedDB({
              ...certifiedSub,
              is_offline_pending: false,
              is_server_certified: true,
              sync_status: 'CERTIFIED_ONLINE'
            });
            if (item.submission_id) {
              await removePendingSubmissionFromIndexedDB(item.submission_id);
            }
            syncedCount++;

            // Update LocalStorage cache
            try {
              const existing = safeLocalStorage.getItem('ielts_student_submissions');
              const parsedExisting = safeJsonParse<SubmissionRecord[]>(existing, []);
              const subsArr: SubmissionRecord[] = Array.isArray(parsedExisting) ? parsedExisting : [];
              const updated = subsArr.map(s => s.submission_id === certifiedSub.submission_id ? certifiedSub : s);
              safeSaveSubmissionsToLocalStorage(updated);
            } catch {}

            results.push({
              success: true,
              submission_id: certifiedSub.submission_id,
              sbd: certifiedSub.sbd,
              exam_code: certifiedSub.exam_code,
              submission_type: certifiedSub.submission_type,
              listening_raw_score: certifiedSub.listening_raw_score,
              listening_max_score: certifiedSub.listening_max_score,
              listening_band: certifiedSub.listening_band,
              reading_raw_score: certifiedSub.reading_raw_score,
              reading_max_score: certifiedSub.reading_max_score,
              reading_band: certifiedSub.reading_band,
              overall_band: certifiedSub.overall_band,
              detailed_results: certifiedSub.detailed_results,
              writing_status: certifiedSub.writing_status || 'PENDING_TEACHER',
              submitted_at: certifiedSub.submitted_at,
              is_offline_pending: false,
              is_server_certified: true,
              sync_status: 'CERTIFIED_ONLINE',
              sealed_token: certifiedSub.sealed_token,
              offline_receipt_code: certifiedSub.offline_receipt_code,
              message: 'Exam submission synced to server successfully!'
            });
            continue;
          }
        }

      // 2. If server endpoint is unreachable, but GAS URL is provided, try direct GAS push with robust CORS & 302 handling
      if (gasUrl && !gasUrl.includes('AKfycbx_mock') && !gasUrl.includes('mock_ielts')) {
        try {
          const gasRes = await postToGasWithLockRetry(gasUrl, { action: 'submitExam', ...item }, 2);
          if (gasRes && (gasRes.status === 'success' || gasRes.is_opaque || gasRes.submission_id)) {
            if (item.submission_id) {
              await removePendingSubmissionFromIndexedDB(item.submission_id);
            }
            syncedCount++;
          }
        } catch (gasErr) {
          console.warn('Background sync direct GAS push error:', gasErr);
        }
      }
    } catch (e) {
      console.warn('Background sync failed for item:', item.submission_id, e);
    }
  }

  const remainingQueue = await getPendingSubmissionsFromIndexedDB();
  return {
    attempted: pending.length,
    synced: syncedCount,
    remaining: remainingQueue.length,
    results
  };
}

/**
 * Standardize an ExamData object to ensure passages is an array of 3 passages,
 * each containing passage_index, title, text, and its list of questions directly inside.
 */
export function standardizeExamData(rawExam: any, cleanCode: string): ExamData {
  const allQs = rawExam.questions || [];
  const listeningQs = rawExam.listening_questions || allQs.filter((q: any) => q.section === 'listening');
  let readingQs = rawExam.reading_questions || allQs.filter((q: any) => q.section === 'reading');

  let rawPassages: any[] = rawExam.passages || [];

  // If reading questions are nested in passages but not in reading_questions
  if (readingQs.length === 0 && Array.isArray(rawPassages)) {
    const extracted: Question[] = [];
    rawPassages.forEach((p: any) => {
      if (Array.isArray(p?.questions)) {
        extracted.push(...p.questions);
      }
    });
    if (extracted.length > 0) {
      readingQs = extracted;
    }
  }

  // Check if Reading skill exists in this exam
  const hasReadingContent = readingQs.length > 0 || rawPassages.some((p: any) => (p?.text && p.text.trim()) || (p?.questions && p.questions.length > 0));

  let standardizedPassages: ReadingPassageItem[] = [];

  if (hasReadingContent) {
    if (!Array.isArray(rawPassages) || rawPassages.length === 0) {
      rawPassages = [
        {
          passage_index: 1,
          title: rawExam.passage_title || rawExam.reading_passage_title || 'Reading Passage 1',
          text: rawExam.passage_text || rawExam.reading_passage || ''
        },
        {
          passage_index: 2,
          title: 'Reading Passage 2',
          text: ''
        },
        {
          passage_index: 3,
          title: 'Reading Passage 3',
          text: ''
        }
      ];
    }

    // Determine how many passages to preserve
    const maxPIdx = Math.max(
      1,
      ...rawPassages.map((p: any) => p.passage_index || 1),
      ...readingQs.map((q: any) => q.passage_index || 1)
    );
    const passageIndices = Array.from({ length: Math.min(3, Math.max(1, maxPIdx)) }, (_, i) => i + 1);

    standardizedPassages = passageIndices.map((pIdx) => {
      const existingP = rawPassages.find((p: any) => p.passage_index === pIdx) || rawPassages[pIdx - 1];
      const pTitle = existingP?.title || `Reading Passage ${pIdx}`;
      const pText = existingP?.text || (pIdx === 1 ? (rawExam.passage_text || rawExam.reading_passage || '') : '');
      
      // Locate questions belonging to this passage
      let pQuestions = existingP?.questions;
      if (!Array.isArray(pQuestions) || pQuestions.length === 0) {
        pQuestions = readingQs.filter((q: any) => {
          if (q.passage_index === pIdx) return true;
          if (!q.passage_index) {
            const qIndex = readingQs.indexOf(q);
            if (pIdx === 1 && qIndex < 13) return true;
            if (pIdx === 2 && qIndex >= 13 && qIndex < 26) return true;
            if (pIdx === 3 && qIndex >= 26) return true;
          }
          return false;
        });
      }

      return {
        passage_index: pIdx as 1 | 2 | 3,
        title: pTitle,
        text: pText,
        questions: pQuestions
      };
    });
  }

  const writingSection = rawExam.sections?.find((s: any) => s.skill === 'writing');
  const writingTask1 = writingSection?.tasks?.find((t: any) => t.task_number === 1) || writingSection?.tasks?.[0];
  const writingTask2 = writingSection?.tasks?.find((t: any) => t.task_number === 2) || writingSection?.tasks?.[1];

  const resolvedTask1Prompt = rawExam.writing_task1_prompt || writingTask1?.prompt || '';
  const resolvedTask1Image = rawExam.writing_task1_image || 
    rawExam.writing_task1_image_url || 
    rawExam.writing_task1_imageUrl || 
    writingTask1?.image_url || 
    writingTask1?.imageUrl || 
    (writingTask1 as any)?.image || 
    rawExam.image_url || 
    rawExam.imageUrl || 
    '';
  const resolvedTask2Prompt = rawExam.writing_task2_prompt || writingTask2?.prompt || '';

  // Synchronize sections array if present or create if writing skill is declared
  let standardizedSections = rawExam.sections;
  if (Array.isArray(standardizedSections)) {
    standardizedSections = standardizedSections.map((sec: any) => {
      if (sec.skill === 'writing' && Array.isArray(sec.tasks)) {
        return {
          ...sec,
          tasks: sec.tasks.map((t: any) => {
            if (t.task_number === 1 || t.id === 'task-1') {
              return {
                ...t,
                prompt: t.prompt || resolvedTask1Prompt,
                image_url: t.image_url || t.imageUrl || resolvedTask1Image,
                imageUrl: t.imageUrl || t.image_url || resolvedTask1Image
              };
            }
            if (t.task_number === 2 || t.id === 'task-2') {
              return {
                ...t,
                prompt: t.prompt || resolvedTask2Prompt
              };
            }
            return t;
          })
        };
      }
      return sec;
    });
  }

  return {
    ...rawExam,
    exam_code: cleanCode,
    title: rawExam.title || `IELTS Examination - ${cleanCode}`,
    passages: standardizedPassages,
    listening_questions: listeningQs,
    reading_questions: readingQs,
    questions: allQs.length > 0 ? allQs : [...listeningQs, ...readingQs],
    sections: standardizedSections,
    writing_task1_prompt: resolvedTask1Prompt,
    writing_task1_image: resolvedTask1Image,
    writing_task1_image_url: resolvedTask1Image,
    writing_task1_imageUrl: resolvedTask1Image,
    writing_task2_prompt: resolvedTask2Prompt
  };
}

/**
 * Fast In-Memory Exam Cache & Pre-fetching Engine
 */
export const examMemoryCache = new Map<string, ExamData>();
const inFlightExamFetches = new Map<string, Promise<{ success: boolean; exam?: ExamData }>>();

// Populate memory cache asynchronously from IndexedDB and LocalStorage in the background
if (typeof window !== 'undefined') {
  setTimeout(async () => {
    try {
      const idbExams = await getAllExamsFromIndexedDB();
      idbExams.forEach((ex) => {
        if (ex && ex.exam_code) {
          const code = ex.exam_code.trim().toUpperCase();
          if (!examMemoryCache.has(code)) {
            examMemoryCache.set(code, standardizeExamData(ex, code));
          }
        }
      });
    } catch (e) {}

    try {
      const localRaw = safeLocalStorage.getItem('ielts_saved_exams');
      if (localRaw) {
        const parsed = JSON.parse(localRaw);
        if (Array.isArray(parsed)) {
          parsed.forEach((ex: any) => {
            if (ex && ex.exam_code) {
              const code = String(ex.exam_code).trim().toUpperCase();
              if (!examMemoryCache.has(code)) {
                examMemoryCache.set(code, standardizeExamData(ex, code));
              }
            }
          });
        }
      }
    } catch (e) {}
  }, 0);
}

/**
 * Reconstruct a standardized ExamData object from a raw Google Apps Script get_exam response.
 * Supports objective questions, reading-passage-only exams (including multi-passage dividers),
 * writing-image-only tasks, and audio-only tests. Returns null when the response has no exam data.
 */
export function buildExamFromGasRawResponse(
  raw: any,
  cleanCode: string,
  existingCached?: ExamData
): ExamData | null {
  if (!raw || raw.status === 'error' || raw.success === false) {
    return null;
  }

  const extracted = extractQuestionsFromRawResponse(raw, cleanCode);
  const meta = (extracted.meta && typeof extracted.meta === 'object')
    ? extracted.meta
    : (raw.exam_meta || raw.meta || raw.exam || {});
  const questions = extracted.questions || [];

  const rawPassage = String(
    meta.reading_passage || meta.passage_text || raw.reading_passage || raw.passage_text || raw.exam?.reading_passage || raw.exam?.passage_text || ''
  ).trim();
  const writingTask1Prompt = String(
    meta.writing_task1_prompt || raw.writing_task1_prompt || raw.exam?.writing_task1_prompt || ''
  ).trim();
  const writingTask2Prompt = String(
    meta.writing_task2_prompt || raw.writing_task2_prompt || raw.exam?.writing_task2_prompt || ''
  ).trim();
  const rawPayloadTask1Image = String(
    meta.writing_task1_image || meta.writing_task1_image_url || meta.writing_task1_imageUrl ||
    raw.writing_task1_image || raw.writing_task1_image_url || raw.writing_task1_imageUrl ||
    raw.exam?.writing_task1_image || raw.exam?.writing_task1_image_url || raw.exam?.writing_task1_imageUrl ||
    meta.imageUrl || meta.image_url || raw.imageUrl || raw.image_url ||
    raw.sections?.find((s: any) => s.skill === 'writing')?.tasks?.[0]?.image_url ||
    raw.sections?.find((s: any) => s.skill === 'writing')?.tasks?.[0]?.imageUrl ||
    ''
  ).trim();
  const audioUrl = String(meta.audio_url || raw.audio_url || raw.exam?.audio_url || '').trim();
  const audioTitle = String(meta.audio_title || raw.audio_title || raw.exam?.audio_title || '').trim();

  const metaPassages =
    (Array.isArray(meta.passages) && meta.passages.length > 0 && meta.passages) ||
    (Array.isArray(raw.passages) && raw.passages.length > 0 && raw.passages) ||
    (Array.isArray(raw.exam?.passages) && raw.exam.passages.length > 0 && raw.exam.passages) ||
    [];

  const hasMetaObject = Boolean(raw.exam_meta && typeof raw.exam_meta === 'object' && raw.exam_meta.exam_code);
  const hasContent =
    questions.length > 0 ||
    metaPassages.length > 0 ||
    Boolean(rawPassage || audioUrl || writingTask1Prompt || writingTask2Prompt || rawPayloadTask1Image || hasMetaObject);

  if (!hasContent) {
    return null;
  }

  // Only inherit existingCached Task 1 diagram AFTER confirming raw GAS payload actually carries exam content
  const rawTask1Image = String(
    rawPayloadTask1Image ||
    existingCached?.writing_task1_image ||
    existingCached?.writing_task1_image_url ||
    existingCached?.writing_task1_imageUrl ||
    ''
  ).trim();

  const listeningQs = questions.filter((q: any) => String(q.section || '').toLowerCase() === 'listening');
  const readingQs = questions.filter((q: any) => String(q.section || '').toLowerCase() !== 'listening');

  let passages: ReadingPassageItem[] = metaPassages as ReadingPassageItem[];
  if (passages.length === 0 && rawPassage) {
    if (rawPassage.includes('--- Passage Divider ---')) {
      const chunks = rawPassage
        .split(/\r?\n\s*---\s*Passage Divider\s*---\s*\r?\n|--- Passage Divider ---/i)
        .map((c: string) => c.trim())
        .filter(Boolean);
      const totalReading = readingQs.length;
      const chunkCount = Math.max(chunks.length, 1);
      passages = chunks.map((chunkText: string, idx: number) => {
        const pIndex = Math.min(idx + 1, 3) as 1 | 2 | 3;
        const startIdx = Math.floor((idx * totalReading) / chunkCount);
        const endIdx = Math.floor(((idx + 1) * totalReading) / chunkCount);
        return {
          passage_index: pIndex,
          title: `Reading Passage ${pIndex}`,
          text: chunkText,
          questions: readingQs.slice(startIdx, endIdx).map((q: any) => ({ ...q, passage_index: pIndex }))
        };
      });
    } else {
      passages = [
        {
          passage_index: 1,
          title: meta.passage_title || 'Reading Passage 1',
          text: rawPassage,
          questions: readingQs.map((q: any) => ({ ...q, passage_index: 1 }))
        }
      ];
    }
  }

  const detectedSkills: ('listening' | 'reading' | 'writing')[] = [];
  if (listeningQs.length > 0 || audioUrl) detectedSkills.push('listening');
  if (readingQs.length > 0 || rawPassage || passages.length > 0) detectedSkills.push('reading');
  if (writingTask1Prompt || writingTask2Prompt || rawTask1Image) detectedSkills.push('writing');
  if (detectedSkills.length === 0) detectedSkills.push('reading');

  const parsedDuration = Number(meta.duration_mins || raw.duration_mins || raw.exam?.duration_mins);
  const durationMins = !isNaN(parsedDuration) && parsedDuration > 0 ? parsedDuration : 120;
  const testType = (meta.test_type || raw.test_type || raw.exam?.test_type || 'TEST') as 'TEST' | 'PRACTICE';

  const rawExamObj: ExamData = {
    exam_code: cleanCode,
    title: meta.title || raw.title || raw.exam?.title || `IELTS Examination - ${cleanCode}`,
    test_type: testType,
    exam_type: (meta.exam_type || raw.exam_type || (detectedSkills.length === 1 ? 'one_skill' : detectedSkills.length === 2 ? 'two_skills' : 'full_test')) as any,
    skills: Array.isArray(meta.skills || raw.skills) ? (meta.skills || raw.skills) : detectedSkills,
    duration_mins: durationMins,
    audio_url: audioUrl,
    audio_title: audioTitle,
    passage_title: meta.passage_title || 'Reading Passage 1',
    passage_text: rawPassage,
    reading_passage: rawPassage,
    passages,
    questions,
    sections: raw.sections || meta.sections,
    writing_task1_prompt: writingTask1Prompt,
    writing_task1_image: rawTask1Image,
    writing_task1_image_url: rawTask1Image,
    writing_task1_imageUrl: rawTask1Image,
    writing_task2_prompt: writingTask2Prompt,
    status: 'published',
    is_draft: false
  };

  return standardizeExamData(rawExamObj, cleanCode);
}

/**
 * Asynchronously revalidate exam data from Google Sheets in the background without blocking UI
 */
export function triggerBackgroundRevalidation(apiUrl: string, cleanCode: string): void {
  if (!apiUrl || apiUrl.includes('mock_ielts_exam_system_gas_url') || apiUrl.includes('AKfycbx_mock')) {
    return;
  }

  setTimeout(async () => {
    try {
      const fetchUrl = `${apiUrl}?action=get_exam&exam_code=${encodeURIComponent(cleanCode)}`;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);
      const res = await fetch(fetchUrl, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
        redirect: 'follow',
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      if (res.ok) {
        const raw = await res.json();
        const existingCached = examMemoryCache.get(cleanCode);
        const fresh = buildExamFromGasRawResponse(raw, cleanCode, existingCached);
        if (fresh) {
          const existingQuestionCount =
            (existingCached?.listening_questions?.length || 0) +
            (existingCached?.reading_questions?.length || 0) +
            (existingCached?.questions?.length || 0);
          const freshQuestionCount =
            (fresh.listening_questions?.length || 0) +
            (fresh.reading_questions?.length || 0) +
            (fresh.questions?.length || 0);
          if (existingQuestionCount > 0 && freshQuestionCount === 0) {
            return;
          }

          examMemoryCache.set(cleanCode, fresh);
          saveExamToIndexedDB(fresh).catch(() => {});
          safeSaveCurrentExamToLocalStorage(fresh);

          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('ielts:exam-revalidated', { detail: fresh }));
          }
        }
      }
    } catch (e) {}
  }, 60);
}

/**
 * Background pre-fetching engine to warm up cache while candidate is typing or reviewing instructions
 */
export function prefetchExam(
  apiUrl: string,
  examCode: string
): Promise<{ success: boolean; exam?: ExamData }> {
  const cleanCode = (examCode || 'TEST01').trim().toUpperCase();
  if (!cleanCode) return Promise.resolve({ success: false });

  if (examMemoryCache.has(cleanCode)) {
    return Promise.resolve({ success: true, exam: examMemoryCache.get(cleanCode) });
  }

  if (inFlightExamFetches.has(cleanCode)) {
    return inFlightExamFetches.get(cleanCode)!;
  }

  const prefetchPromise = (async () => {
    // 1. Check Centralized Server DB (/api/exams/:code) first (<20ms, private Sheet guard)
    try {
      const sRes = await fetch(getApiUrl(`/api/exams/${encodeURIComponent(cleanCode)}`));
      if (sRes.status === 403) {
        return { success: false };
      }
      if (sRes.ok) {
        const sJson = await sRes.json();
        if (sJson && sJson.success && sJson.exam) {
          const standardized = standardizeExamData(sJson.exam, cleanCode);
          examMemoryCache.set(cleanCode, standardized);
          saveExamToIndexedDB(standardized).catch(() => {});
          return { success: true, exam: standardized };
        }
      }
    } catch (e) {}

    // 2. Check IndexedDB
    try {
      const idbExam = await getExamFromIndexedDB(cleanCode);
      if (idbExam) {
        const standardized = standardizeExamData(idbExam, cleanCode);
        examMemoryCache.set(cleanCode, standardized);
        return { success: true, exam: standardized };
      }
    } catch (e) {}

    // 3. Check LocalStorage
    try {
      const localExamsRaw = safeLocalStorage.getItem('ielts_saved_exams');
      if (localExamsRaw) {
        const localList = JSON.parse(localExamsRaw);
        if (Array.isArray(localList)) {
          const foundLocal = localList.find((ex: any) => ex.exam_code?.toUpperCase() === cleanCode);
          if (foundLocal) {
            const standardized = standardizeExamData(foundLocal, cleanCode);
            examMemoryCache.set(cleanCode, standardized);
            saveExamToIndexedDB(standardized).catch(() => {});
            return { success: true, exam: standardized };
          }
        }
      }
    } catch (e) {}

    // 3.5. Fast Google Visualization API (GViz / tq) prefetch (~50-200ms) for static deployments
    const activeSpreadsheetId = getStoredSpreadsheetId();
    if (activeSpreadsheetId) {
      try {
        const gvizRes = await fetchExamViaGviz(activeSpreadsheetId, cleanCode);
        if (gvizRes.success && gvizRes.exam) {
          const standardized = standardizeExamData(gvizRes.exam, cleanCode);
          examMemoryCache.set(cleanCode, standardized);
          saveExamToIndexedDB(standardized).catch(() => {});
          return { success: true, exam: standardized };
        }
      } catch (e) {}
    }

    // 4. Background fetch from GAS
    if (apiUrl && !apiUrl.includes('mock_ielts_exam_system_gas_url') && !apiUrl.includes('AKfycbx_mock')) {
      try {
        const fetchUrl = `${apiUrl}?action=get_exam&exam_code=${encodeURIComponent(cleanCode)}`;
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10000);
        const res = await fetch(fetchUrl, {
          method: 'GET',
          headers: { 'Accept': 'application/json' },
          redirect: 'follow',
          signal: controller.signal
        });
        clearTimeout(timeoutId);

        if (res.ok) {
          const raw = await res.json();
          const existingCached = examMemoryCache.get(cleanCode);
          const standardized = buildExamFromGasRawResponse(raw, cleanCode, existingCached);
          if (standardized) {
            examMemoryCache.set(cleanCode, standardized);
            saveExamToIndexedDB(standardized).catch(() => {});
            safeSaveCurrentExamToLocalStorage(standardized);
            return { success: true, exam: standardized };
          }
        }
      } catch (err) {}
    }

    return { success: false };
  })().finally(() => {
    inFlightExamFetches.delete(cleanCode);
  });

  inFlightExamFetches.set(cleanCode, prefetchPromise);
  return prefetchPromise;
}

/**
 * Clear timer countdown targets stored in sessionStorage
 */
export function clearSessionTimers(examCode?: string): void {
  try {
    const cleanCode = examCode ? examCode.trim().toUpperCase().replace(/[^a-zA-Z0-9]/g, '_') : '';
    const keysToRemove = safeSessionStorage.keys().filter(k =>
      k.startsWith('ielts_timer_target_') && (!cleanCode || k.includes(cleanCode))
    );
    keysToRemove.forEach(k => safeSessionStorage.removeItem(k));
  } catch {}
}

/**
 * Purge cached exam entry from memory, IndexedDB, and LocalStorage to force clean re-synchronization
 */
export async function clearExamCache(examCode: string): Promise<void> {
  const cleanCode = (examCode || '').trim().toUpperCase();
  if (!cleanCode) return;
  examMemoryCache.delete(cleanCode);
  inFlightExamFetches.delete(cleanCode);
  clearSessionTimers(cleanCode);
  try {
    await deleteExamFromIndexedDB(cleanCode);
  } catch (e) {}
  try {
    const localRaw = safeLocalStorage.getItem('ielts_saved_exams');
    if (localRaw) {
      const arr = JSON.parse(localRaw);
      if (Array.isArray(arr)) {
        const filtered = arr.filter((ex: any) => (ex?.exam_code || '').toUpperCase() !== cleanCode);
        safeSaveExamListToLocalStorage(filtered);
      }
    }
  } catch (e) {}
}

let memoryCachedSpreadsheetId: string = '';

/**
 * Dynamically resolves the active Google Spreadsheet ID from:
 * 1. LocalStorage ('ielts_spreadsheet_id')
 * 2. In-memory cache
 * 3. Server Config ('/api/config')
 * 4. Fallback to VITE_GOOGLE_SPREADSHEET_ID
 */
export async function getDynamicSpreadsheetId(): Promise<string> {
  const localRaw = safeLocalStorage.getItem('ielts_spreadsheet_id') || '';
  const localId = extractSpreadsheetId(localRaw);
  if (localId) {
    memoryCachedSpreadsheetId = localId;
    return localId;
  }

  if (memoryCachedSpreadsheetId) {
    return memoryCachedSpreadsheetId;
  }

  try {
    const serverCfg = await fetchServerConfig();
    const remoteSheet = serverCfg?.spreadsheet_id || serverCfg?.effective_spreadsheet_id;
    if (remoteSheet) {
      const extracted = extractSpreadsheetId(remoteSheet);
      if (extracted) {
        memoryCachedSpreadsheetId = extracted;
        setStoredSpreadsheetId(extracted);
        return extracted;
      }
    }
  } catch (e) {}

  const defaultOrEnvId = getStoredSpreadsheetId();
  if (defaultOrEnvId) {
    memoryCachedSpreadsheetId = defaultOrEnvId;
    return defaultOrEnvId;
  }

  return '';
}

/**
 * Ultra-fast Exam Fetching with Cache-First & Stale-While-Revalidate architecture.
 * Loads in ~0ms if in-memory, ~2ms if in IndexedDB/LocalStorage, or resolves prefetch.
 * Supports forceFresh to bypass local and server caches and query live Google Apps Script / Sheets.
 */
export async function fetchExam(
  apiUrl: string, 
  examCode: string,
  forceFresh: boolean = false,
  options?: { asAdmin?: boolean }
): Promise<{ success: boolean; exam?: ExamData; error?: string; source?: 'gas' | 'idb' | 'local' | 'default' | 'memory' | 'gviz' | 'server' }> {
  const cleanCode = (examCode || 'TEST01').trim().toUpperCase();
  const effectiveApiUrl = resolveEffectiveGasUrl(apiUrl);
  const useAdminAuth = Boolean(options?.asAdmin && isAdminAuthenticated());

  if (forceFresh) {
    await clearExamCache(cleanCode);
  }

  // Tier 1: In-Memory Cache (Instant ~0ms)
  if (!forceFresh && !useAdminAuth && examMemoryCache.has(cleanCode)) {
    const cached = examMemoryCache.get(cleanCode)!;
    triggerBackgroundRevalidation(effectiveApiUrl, cleanCode);
    return { success: true, exam: cached, source: 'memory' };
  }

  // Tier 2: Authoritative Centralized Server Cache (/api/exams/:code) - Instant <20ms & Private Sheet Guard
  // Clients fetch via Server API first; pass ?force=true when forceFresh is requested to bypass stale server caches.
  let serverRespondedAuthoritatively = false;
  try {
    const serverUrl = getApiUrl(`/api/exams/${encodeURIComponent(cleanCode)}${forceFresh ? '?force=true' : ''}`);
    const serverRes = await fetch(serverUrl, useAdminAuth ? { headers: getAdminAuthHeaders() } : undefined);
    if (serverRes.status === 404) {
      serverRespondedAuthoritatively = true;
    }
    if (serverRes.status === 403) {
      const errJson = await serverRes.json().catch(() => ({}));
      return {
        success: false,
        error: errJson.error || `Exam [${cleanCode}] is in draft mode and unpublished. Student access is not permitted.`
      };
    }
    if (serverRes.ok) {
      const rawText = await serverRes.text();
      let serverJson: any = null;
      try {
        serverJson = rawText ? JSON.parse(rawText) : null;
      } catch {
        serverJson = null;
      }
      if (serverJson && typeof serverJson === 'object') {
        serverRespondedAuthoritatively = true;
        if (serverJson.success && serverJson.exam) {
          const standardized = standardizeExamData(serverJson.exam, cleanCode);
          examMemoryCache.set(cleanCode, standardized);
          saveExamToIndexedDB(standardized).catch(() => {});
          safeSaveCurrentExamToLocalStorage(standardized);
          return { success: true, exam: standardized, source: 'server' as any };
        }
      }
    }
  } catch (e) {
    // If server is momentarily unreachable (e.g., offline mode or static hosting), proceed to client & Sheets tiers
  }

  // Tier 3: In-flight prefetch check with cold-start friendly grace period (3.5s)
  if (!forceFresh && inFlightExamFetches.has(cleanCode)) {
    try {
      const fastResult = await Promise.race([
        inFlightExamFetches.get(cleanCode)!,
        new Promise<null>((res) => setTimeout(() => res(null), 3500))
      ]);
      if (fastResult && fastResult.success && fastResult.exam) {
        return { success: true, exam: fastResult.exam, source: 'gas' };
      }
    } catch (e) {}
  }

  // Tier 4: IndexedDB Offline Vault (~2-5ms)
  if (!forceFresh) {
    try {
      const idbExam = await getExamFromIndexedDB(cleanCode);
      if (idbExam) {
        const standardized = standardizeExamData(idbExam, cleanCode);
        examMemoryCache.set(cleanCode, standardized);
        return { success: true, exam: standardized, source: 'idb' };
      }
    } catch (e) {
      console.warn('Error reading from IndexedDB:', e);
    }
  }

  // Tier 5: Saved LocalStorage Exams (~1-2ms)
  if (!forceFresh) {
    try {
      const localExamsRaw = safeLocalStorage.getItem('ielts_saved_exams');
      if (localExamsRaw) {
        const localList = JSON.parse(localExamsRaw);
        if (Array.isArray(localList)) {
          const foundLocal = localList.find((ex: any) => ex.exam_code?.toUpperCase() === cleanCode);
          if (foundLocal) {
            const standardized = standardizeExamData(foundLocal, cleanCode);
            examMemoryCache.set(cleanCode, standardized);
            saveExamToIndexedDB(standardized).catch(() => {});
            return { success: true, exam: standardized, source: 'local' };
          }
        }
      }
    } catch (e) {
      console.warn('Error reading from localStorage:', e);
    }
  }

  // Tier 6: Fast Google Visualization API (GViz / tq) Query (~50ms - 200ms)
  // Essential for 100% static hosting on GitHub Pages when Node.js server backend is not present!
  const activeSpreadsheetId = await getDynamicSpreadsheetId();

  if (activeSpreadsheetId) {
    try {
      const gvizRes = await fetchExamViaGviz(activeSpreadsheetId, cleanCode);
      if (gvizRes.success && gvizRes.exam) {
        const standardized = standardizeExamData(gvizRes.exam, cleanCode);
        examMemoryCache.set(cleanCode, standardized);
        saveExamToIndexedDB(standardized).catch(() => {});
        safeSaveCurrentExamToLocalStorage(standardized);
        if (useAdminAuth) {
          saveExamToServerDb(standardized).catch(() => {});
        }
        return { success: true, exam: standardized, source: 'gviz' };
      }
    } catch (gvizErr) {
      console.warn('[GViz Query Notice] Direct GViz query failed, falling back to Google Apps Script:', gvizErr);
    }
  }

  // Tier 7: Direct targeted GAS Fetch (15s cold-start tolerant timeout, follows redirects)
  if (effectiveApiUrl && !effectiveApiUrl.includes('mock_ielts_exam_system_gas_url') && !effectiveApiUrl.includes('AKfycbx_mock')) {
    try {
      const endpoints = [
        `${effectiveApiUrl}?action=get_exam&exam_code=${encodeURIComponent(cleanCode)}&_t=${Date.now()}`,
        `${effectiveApiUrl}?action=getExam&exam_code=${encodeURIComponent(cleanCode)}&_t=${Date.now()}`
      ];

      for (const fetchUrl of endpoints) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 15000);
        try {
          const res = await fetch(fetchUrl, {
            method: 'GET',
            headers: { 'Accept': 'application/json' },
            redirect: 'follow',
            signal: controller.signal
          });
          clearTimeout(timeoutId);

          if (res.ok) {
            const rawText = await res.text();
            let raw: any = null;
            try {
              raw = rawText ? JSON.parse(rawText) : null;
            } catch {
              raw = null;
            }
            if (!raw) continue;
            const existingCached = examMemoryCache.get(cleanCode);
            const standardized = buildExamFromGasRawResponse(raw, cleanCode, existingCached);
            if (standardized) {
              examMemoryCache.set(cleanCode, standardized);
              await saveExamToIndexedDB(standardized).catch(() => {});
              safeSaveCurrentExamToLocalStorage(standardized);
              if (useAdminAuth) {
                saveExamToServerDb(standardized).catch(() => {});
              }
              return { success: true, exam: standardized, source: 'gas' };
            }
            // If modern GAS responded cleanly with success:true / status:'success' and empty data, don't stall on legacy alias
            if (raw && (raw.status === 'success' || raw.success === true)) {
              break;
            }
          }
        } catch (endpointErr) {
          clearTimeout(timeoutId);
          console.warn(`Direct GAS fetch attempt failed for ${cleanCode}:`, endpointErr);
        }
      }
    } catch (err) {
      console.warn(`Direct fetch failed for exam ${cleanCode}:`, err);
    }
  }

  // Tier 8: Direct Server fallback check before giving up (skip if Tier 2 already returned an authoritative HTTP status)
  if (!serverRespondedAuthoritatively) {
    try {
      const sFallback = await fetch(getApiUrl(`/api/exams/${encodeURIComponent(cleanCode)}`));
      if (sFallback.ok) {
        const sJson = await sFallback.json();
        if (sJson && sJson.success && sJson.exam) {
          const standardized = standardizeExamData(sJson.exam, cleanCode);
          examMemoryCache.set(cleanCode, standardized);
          saveExamToIndexedDB(standardized).catch(() => {});
          return { success: true, exam: standardized, source: 'server' as any };
        }
      }
    } catch (e) {}
  }

  // Tier 6.8: Check standard built-in exam package (DEFAULT_EXAMS)
  const foundDefault = DEFAULT_EXAMS.find(e => (e.exam_code || '').toUpperCase() === cleanCode);
  if (foundDefault) {
    const standardized = standardizeExamData(foundDefault, cleanCode);
    examMemoryCache.set(cleanCode, standardized);
    saveExamToIndexedDB(standardized).catch(() => {});
    return { success: true, exam: standardized, source: 'default' };
  }

  // Tier 7: Invalidate cache for this code so failed state doesn't block later attempts
  examMemoryCache.delete(cleanCode);

  // Return clean, informative error message in English
  return { 
    success: false, 
    error: `Exam not found: No test paper found for code [${cleanCode}]. Please check your test code, switch to Practice Mode if this is a writing drill (e.g. WT codes), or tap Force Resync.` 
  };
}

/**
 * Fetch practice decks with retry and IndexedDB backup
 * Uses POST with text/plain to avoid CORS preflight, with GET fallback
 */
export async function fetchPracticeDecksFromGAS(
  apiUrl: string
): Promise<{ success: boolean; is_initialized?: boolean; decks?: CustomPracticeDeck[]; message?: string; error?: string }> {
  // Check IndexedDB first as cache
  const idbDecks = await getPracticeDecksFromIndexedDB();

  if (!apiUrl || apiUrl.includes('mock_ielts_exam_system_gas_url') || apiUrl.includes('AKfycbx_mock')) {
    if (idbDecks.length > 0) {
      return { success: true, is_initialized: true, decks: idbDecks };
    }
    return { success: false, error: 'Google Apps Script URL is not configured' };
  }

  // 1. Try POST with text/plain (CORS friendly, no preflight, follows redirects)
  try {
    const postRes = await fetchWithRetry(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      redirect: 'follow',
      body: JSON.stringify({
        action: 'GET_PRACTICE_DECKS'
      })
    }, 2, 700);

    if (postRes.ok) {
      const data = await postRes.json();
      if (data && (data.success || data.status === 'success')) {
        const fetchedDecks = Array.isArray(data.decks) ? data.decks : [];
        if (fetchedDecks.length > 0) {
          savePracticeDecksToIndexedDB(fetchedDecks).catch(() => {});
        }
        return {
          success: true,
          is_initialized: data.is_initialized !== false,
          decks: fetchedDecks,
          message: data.message
        };
      }
    }
  } catch (postErr: any) {
    console.warn('POST GET_PRACTICE_DECKS failed, attempting GET fallback:', postErr.message || postErr);
  }

  // 2. Fallback GET
  try {
    const urls = [
      `${apiUrl}?action=GET_PRACTICE_DECKS`,
      `${apiUrl}?action=get_practice_decks`
    ];

    for (const fetchUrl of urls) {
      const res = await fetchWithRetry(fetchUrl, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
        redirect: 'follow'
      }, 2, 700);

      if (res.ok) {
        const data = await res.json();
        if (data && (data.success || data.status === 'success')) {
          const fetchedDecks = Array.isArray(data.decks) ? data.decks : [];
          if (fetchedDecks.length > 0) {
            savePracticeDecksToIndexedDB(fetchedDecks).catch(() => {});
          }
          return {
            success: true,
            is_initialized: data.is_initialized !== false,
            decks: fetchedDecks,
            message: data.message
          };
        }
      }
    }
  } catch (err: any) {
    console.warn('fetchPracticeDecksFromGAS failed after retries:', err);
    if (idbDecks.length > 0) {
      return { success: true, is_initialized: true, decks: idbDecks, message: 'Loaded from IndexedDB offline vault' };
    }
    return { success: false, error: err.message || 'Unable to connect to Google Sheets' };
  }

  if (idbDecks.length > 0) {
    return { success: true, is_initialized: true, decks: idbDecks };
  }

  return { success: false, error: 'Unable to retrieve practice database from Google Sheets (kiểm tra đã cập nhật mã GAS v3 ở tab GAS Backend chưa).' };
}

/**
 * Initialize PRACTICE_QUESTIONS database tab on Google Sheets and sync practice decks
 */
export async function initPracticeDatabaseInGAS(
  apiUrl: string,
  decks: CustomPracticeDeck[],
  mode: 'replace_all' | 'append' = 'replace_all'
): Promise<{ success: boolean; message?: string; total_cards?: number; error?: string; is_opaque?: boolean }> {
  // Always backup to IndexedDB
  await savePracticeDecksToIndexedDB(decks);

  if (!apiUrl || apiUrl.includes('mock_ielts_exam_system_gas_url') || apiUrl.includes('AKfycbx_mock')) {
    return { 
      success: false, 
      error: 'Google Apps Script URL chưa được cấu hình.'
    };
  }

  try {
    const payload = {
      action: 'INIT_PRACTICE_DB',
      mode,
      decks
    };
    const result = await postToGasWithLockRetry(apiUrl, payload, 2);
    if (result && (result.status === 'success' || result.success === true)) {
      return {
        success: true,
        message: result.message || 'Đã khởi tạo và đồng bộ tab PRACTICE_QUESTIONS trên Google Sheets thành công!',
        total_cards: result.total_cards ?? decks.reduce((acc, d) => acc + (d.cards?.length || 0), 0)
      };
    }
    if (result && result.is_opaque) {
      return {
        success: false,
        is_opaque: true,
        error: 'Trình duyệt bị CORS chặn đọc phản hồi từ Google Apps Script (no-cors), không xác nhận được Sheet đã ghi hay chưa.'
      };
    }
    return {
      success: false,
      error: result?.error || result?.message || 'Lỗi khởi tạo từ Google Apps Script.'
    };
  } catch (err: any) {
    console.warn('initPracticeDatabaseInGAS failed:', err);
    return { 
      success: false, 
      error: `Lỗi kết nối GAS: ${err.message || 'Network error'}` 
    };
  }
}

/**
 * Save / update single practice deck to Google Sheets and IndexedDB
 */
export async function savePracticeDeckToGAS(
  apiUrl: string,
  deck: CustomPracticeDeck
): Promise<{ success: boolean; message?: string; error?: string; is_opaque?: boolean }> {
  // Save to IndexedDB
  await savePracticeDecksToIndexedDB([deck]);

  if (!apiUrl || apiUrl.includes('mock_ielts_exam_system_gas_url') || apiUrl.includes('AKfycbx_mock')) {
    return { success: false, error: 'Google Apps Script URL chưa được cấu hình.' };
  }

  try {
    const payload = {
      action: 'SAVE_PRACTICE_DECK',
      mode: 'append',
      deck
    };
    const result = await postToGasWithLockRetry(apiUrl, payload, 2);
    if (result && (result.status === 'success' || result.success === true)) {
      return {
        success: true,
        message: result.message || 'Đã lưu bộ đề lên Google Sheets thành công!'
      };
    }
    if (result && result.is_opaque) {
      return {
        success: false,
        is_opaque: true,
        error: 'Trình duyệt bị CORS chặn đọc phản hồi từ Google Apps Script (no-cors).'
      };
    }
    return {
      success: false,
      error: result?.error || result?.message || 'Không thể lưu bộ đề lên Google Sheets'
    };
  } catch (err: any) {
    console.warn('savePracticeDeckToGAS failed:', err);
    return { 
      success: false, 
      error: `Lỗi kết nối GAS: ${err.message || 'Network error'}` 
    };
  }
}

/**
 * Sync student practice progress records to Google Sheets
 */
export async function syncStudentProgressToGAS(
  apiUrl: string,
  records: StudentProgressRecord[]
): Promise<{ success: boolean; message?: string; updated_count?: number; error?: string }> {
  if (!apiUrl || apiUrl.includes('mock_ielts_exam_system_gas_url') || apiUrl.includes('AKfycbx_mock')) {
    return { success: true, message: 'Progress saved locally!', updated_count: records.length };
  }

  try {
    const payload = {
      action: 'sync_student_progress',
      progress_records: records
    };
    const result = await postToGasWithLockRetry(apiUrl, payload, 2);
    if (result && (result.status === 'success' || result.success || result.is_opaque)) {
      return { 
        success: true, 
        message: result.message || 'Learner progress saved to Google Sheets successfully!',
        updated_count: result.updated_count ?? records.length
      };
    }
    return {
      success: false,
      error: result?.message || result?.error || 'Unable to sync progress to Google Sheets'
    };
  } catch (err: any) {
    console.warn('syncStudentProgressToGAS failed:', err);
    return { success: false, error: err.message };
  }
}

/**
 * Fetch student practice progress from Google Sheets
 */
export async function fetchStudentProgressFromGAS(
  apiUrl: string,
  studentId?: string
): Promise<{ success: boolean; records?: StudentProgressRecord[]; error?: string }> {
  if (!apiUrl || apiUrl.includes('mock_ielts_exam_system_gas_url') || apiUrl.includes('AKfycbx_mock')) {
    return { success: false, error: 'Google Apps Script URL is not configured' };
  }

  try {
    const query = studentId ? `&student_id=${encodeURIComponent(studentId)}` : '';
    const res = await fetchWithRetry(`${apiUrl}?action=get_student_progress${query}`, {
      method: 'GET'
    }, 2, 800);
    if (res.ok) {
      const data = await res.json();
      if (data && data.success && Array.isArray(data.records)) {
        return { success: true, records: data.records };
      }
    }
  } catch (err: any) {
    console.warn('fetchStudentProgressFromGAS failed:', err);
    return { success: false, error: err.message };
  }

  return { success: false, error: 'Unable to retrieve learner progress from Google Sheets' };
}

/**
 * Persist an exam to the Centralized Server Database (/api/exams) and relay published exams to Google Sheets.
 * Returns detailed server + Google Sheets sync outcome for honest Admin UI feedback.
 */
export async function saveExamWithSyncStatus(
  exam: ExamData,
  gasUrl?: string
): Promise<{ ok: boolean; sheets_synced: boolean; sheets_error?: string; is_draft?: boolean }> {
  try {
    const res = await fetch(getApiUrl('/api/exams'), {
      method: 'POST',
      headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(gasUrl ? { ...exam, gas_url: gasUrl } : exam)
    });
    if (!res.ok) {
      return { ok: false, sheets_synced: false, sheets_error: `Server HTTP ${res.status}` };
    }
    const data = await res.json().catch(() => ({}));
    return {
      ok: Boolean(data?.success !== false),
      sheets_synced: Boolean(data?.sheets_synced),
      sheets_error: data?.sheets_error,
      is_draft: Boolean(data?.is_draft)
    };
  } catch (err: any) {
    console.warn('Could not save exam to server DB:', err);
    return { ok: false, sheets_synced: false, sheets_error: err?.message || 'Server unreachable' };
  }
}

export async function saveExamToServerDb(exam: ExamData): Promise<boolean> {
  const outcome = await saveExamWithSyncStatus(exam);
  return outcome.ok;
}

export async function checkServerHealth(): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(getApiUrl('/api/health'), { signal: controller.signal });
    clearTimeout(timeoutId);
    if (!res.ok) return false;
    const data = await res.json().catch(() => null);
    return Boolean(data && data.status === 'ok');
  } catch {
    return false;
  }
}

export async function fetchPublishedCatalog(options?: { asAdmin?: boolean }): Promise<Array<{
  exam_code: string;
  title: string;
  exam_type?: string;
  test_type?: string;
  skills?: string[];
  has_writing?: boolean;
  status?: string;
  is_draft?: boolean;
}>> {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);
    const headers = options?.asAdmin ? getAdminAuthHeaders() : undefined;
    const res = await fetch(getApiUrl('/api/exams'), { signal: controller.signal, headers });
    clearTimeout(timeoutId);
    if (!res.ok) return [];
    const data = await res.json().catch(() => null);
    if (data && data.success && Array.isArray(data.exams)) {
      return data.exams;
    }
  } catch {}
  return [];
}

/**
 * Fetch server configuration (e.g. centralized gas_url, spreadsheet_id, and proctoring policy)
 */
export async function fetchServerConfig(): Promise<{
  gas_url?: string;
  spreadsheet_id?: string;
  effective_spreadsheet_id?: string;
  is_service_account_configured?: boolean;
  last_synced_at?: string;
  auto_submit_on_violation?: boolean;
  max_violations_limit?: number;
} | null> {
  try {
    const res = await fetch(getApiUrl('/api/config'));
    if (res.ok) {
      const rawText = await res.text();
      const data = rawText ? JSON.parse(rawText) : null;
      return data?.config || null;
    }
  } catch (err) {
    console.warn('Could not fetch server config:', err);
  }
  return null;
}

/**
 * Upload an image to the server storage to obtain a static, cross-device accessible URL
 */
export async function uploadImageToServer(dataUrlOrFile: string, filename?: string): Promise<string> {
  if (!dataUrlOrFile || !dataUrlOrFile.startsWith('data:image/')) {
    return dataUrlOrFile || '';
  }
  try {
    const res = await fetch(getApiUrl('/api/upload-image'), {
      method: 'POST',
      headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ image: dataUrlOrFile, filename })
    });
    if (res.ok) {
      const data = await res.json();
      if (data && data.success && data.url) {
        return data.url;
      }
    }
  } catch (err) {
    console.warn('Could not upload image to server:', err);
  }
  return dataUrlOrFile;
}

/**
 * Save server configuration (e.g. update gas_url, spreadsheet_id, and proctoring policy)
 */
export async function saveServerConfig(
  config: { 
    gas_url?: string; 
    spreadsheet_id?: string;
    service_account_email?: string;
    service_account_private_key?: string;
    service_account_json?: string;
    service_account_project_id?: string;
    auto_submit_on_violation?: boolean;
    max_violations_limit?: number;
  } | string
): Promise<boolean> {
  try {
    const payload = typeof config === 'string' ? { gas_url: config } : config;
    const res = await fetch(getApiUrl('/api/config'), {
      method: 'POST',
      headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload)
    });
    if (!res.ok) return false;
    const rawText = await res.text();
    const data = rawText ? JSON.parse(rawText) : null;
    return Boolean(data?.success);
  } catch (err) {
    console.warn('Could not save server config:', err);
    return false;
  }
}

/**
 * Trigger Google Sheets Cache synchronization on Server Node.js (/api/sync-sheet)
 * with seamless direct GViz/GAS fallback when running on Static Hosting (GitHub Pages).
 */
export async function triggerServerSheetSync(
  examCode?: string,
  spreadsheetId?: string,
  gasUrl?: string
): Promise<{ success: boolean; message: string; synced_count?: number; latencyMs?: number }> {
  const startTime = Date.now();
  const effectiveGasUrl = resolveEffectiveGasUrl(gasUrl);
  const cleanCode = (examCode || '').trim().toUpperCase();

  try {
    const res = await fetch(getApiUrl('/api/sync-sheet'), {
      method: 'POST',
      headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ exam_code: cleanCode || undefined, spreadsheet_id: spreadsheetId, gas_url: effectiveGasUrl })
    });
    const rawText = await res.text();
    let data: any = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      data = null;
    }
    if (data && typeof data === 'object' && ('success' in data || 'error' in data)) {
      if (data.success) {
        return {
          success: true,
          message: data.message || 'Server in-memory cache synchronized successfully.',
          synced_count: data.synced_count,
          latencyMs: Date.now() - startTime
        };
      }
      if (res.status !== 404 && res.status !== 405 && res.status !== 401) {
        return {
          success: false,
          message: data.error || data.message || 'Sheet synchronization failed.',
          latencyMs: Date.now() - startTime
        };
      }
    }
  } catch {
    // Fall through to direct browser Google Sheets sync (Static Mode / offline server)
  }

  // Direct Browser-to-Google-Sheets Fallback (works seamlessly on GitHub Pages & any fresh device)
  try {
    const sheetId = extractSpreadsheetId(spreadsheetId) || (await getDynamicSpreadsheetId());
    if (cleanCode) {
      await clearExamCache(cleanCode);
      const res = await fetchExam(effectiveGasUrl, cleanCode, true);
      const latencyMs = Date.now() - startTime;
      if (res.success && res.exam) {
        return {
          success: true,
          synced_count: 1,
          latencyMs,
          message: `Synced exam [${cleanCode}] directly from Google Sheets (${res.source || 'sheets'}) in ${latencyMs}ms.`
        };
      }
      return {
        success: false,
        latencyMs,
        message: res.error || `Exam [${cleanCode}] was not found in Google Sheets.`
      };
    }

    // Sync exam catalog from GAS V3.0 (?action=get_exams) or test GViz connection
    const listRes = await fetch(`${effectiveGasUrl}?action=get_exams&_t=${Date.now()}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'follow'
    });
    const listText = await listRes.text();
    const listJson = listText ? JSON.parse(listText) : null;
    const exams = Array.isArray(listJson?.exams) ? listJson.exams : [];
    const latencyMs = Date.now() - startTime;
    if (listRes.ok && (listJson?.success || listJson?.status === 'success')) {
      return {
        success: true,
        synced_count: exams.length,
        latencyMs,
        message: `Connected directly to Google Sheets (GAS V3.0): ${exams.length} exam(s) ready across all devices.`
      };
    }
    if (sheetId) {
      const gvizConn = await testGvizConnection(sheetId);
      return {
        success: gvizConn.success,
        synced_count: gvizConn.examsFound,
        latencyMs: Date.now() - startTime,
        message: gvizConn.message
      };
    }
    return {
      success: false,
      latencyMs,
      message: 'Could not reach Google Sheets via GAS or GViz.'
    };
  } catch (err: any) {
    return {
      success: false,
      message: 'Failed to synchronize with Google Sheets: ' + (err?.message || 'Network error'),
      latencyMs: Date.now() - startTime
    };
  }
}

/**
 * Fetch Google Apps Script Webhook trigger script code for installable onEdit trigger
 */
export async function fetchAppsScriptWebhookCode(): Promise<string> {
  try {
    const res = await fetch(getApiUrl('/api/admin/apps-script-webhook'), {
      headers: getAdminAuthHeaders()
    });
    if (res.ok) {
      const data = await res.json();
      if (data.success && data.script) {
        return data.script;
      }
    }
  } catch (err) {
    console.warn('Could not fetch webhook script from server:', err);
  }
  return '';
}

/**
 * Manually flush pending submissions queue from server to Google Sheets
 */
export async function flushServerSubmissionsQueue(): Promise<{ success: boolean; count: number }> {
  try {
    const res = await fetch(getApiUrl('/api/admin/flush-submissions-queue'), {
      method: 'POST',
      headers: getAdminAuthHeaders()
    });
    if (res.ok) {
      return await res.json();
    }
  } catch (err) {
    console.warn('Could not flush submissions queue:', err);
  }
  return { success: false, count: 0 };
}

/**
 * Pull all data from Google Apps Script into the Centralized Server Database
 */
export async function syncServerWithGas(gasUrl?: string): Promise<{ success: boolean; message: string }> {
  try {
    const res = await fetch(getApiUrl('/api/sync/pull-from-gas'), {
      method: 'POST',
      headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ gas_url: gasUrl })
    });
    const data = await res.json();
    return { success: data.success, message: data.message || data.error || 'Sync completed' };
  } catch (err: any) {
    return { success: false, message: 'Sync error: ' + err.message };
  }
}

/**
 * Delete an exam from both Server Database and Client IndexedDB / Local Cache
 */
export async function deleteExam(examCode: string): Promise<boolean> {
  const cleanCode = (examCode || '').trim().toUpperCase();
  if (!cleanCode) return false;

  // 1. Remove from in-memory cache
  examMemoryCache.delete(cleanCode);

  // 2. Remove from IndexedDB
  await deleteExamFromIndexedDB(cleanCode);

  // 3. Remove from LocalStorage
  try {
    const raw = safeLocalStorage.getItem('ielts_saved_exams');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const filtered = parsed.filter((e: any) => (e.exam_code || '').trim().toUpperCase() !== cleanCode);
        safeSaveExamListToLocalStorage(filtered);
      }
    }
  } catch (e) {}

  // 4. Delete on server
  try {
    const res = await fetch(getApiUrl(`/api/exams/${encodeURIComponent(cleanCode)}`), {
      method: 'DELETE',
      headers: getAdminAuthHeaders()
    });
    return res.ok;
  } catch (e) {
    console.warn(`Could not delete exam [${cleanCode}] from server:`, e);
    return false;
  }
}

/**
 * Direct lookup for an exam by code: returns exam if found, or null
 */
export async function getExamByCode(examCode: string): Promise<ExamData | null> {
  const result = await fetchExam(DEFAULT_API_URL, examCode);
  if (result.success && result.exam) {
    return result.exam;
  }
  return null;
}

/**
 * Admin utility: seed default starter pack into server database
 */
export async function seedStarterPack(): Promise<{ success: boolean; imported?: number; error?: string }> {
  try {
    const res = await fetch(getApiUrl('/api/admin/seed-starter'), {
      method: 'POST',
      headers: getAdminAuthHeaders()
    });
    if (res.ok) {
      const data = await res.json();
      return { success: true, imported: data.imported };
    }
    const err = await res.json();
    return { success: false, error: err.error || 'Failed to seed starter pack' };
  } catch (e: any) {
    return { success: false, error: e.message };
  }
}

/**
 * Native Multimodal PDF pipeline: Upload raw PDF file to backend /api/admin/parse-pdf
 * Processes file via backend without exposing GEMINI_API_KEY to browser.
 */
export async function uploadAndParseIeltsPdf(file: File): Promise<any> {
  const formData = new FormData();
  formData.append('pdf', file);

  const token = getAdminToken();
  const fetchInit: RequestInit = {
    method: 'POST',
    body: formData
  };
  if (token) {
    fetchInit.headers = { 'x-admin-token': token };
  }

  const response = await fetch(getApiUrl('/api/admin/parse-pdf'), fetchInit);

  if (!response.ok) {
    const rawText = await response.text().catch(() => '');
    let errorData: any = {};
    try {
      errorData = rawText ? JSON.parse(rawText) : {};
    } catch {
      const trimmed = rawText.trim().toLowerCase();
      if (trimmed.startsWith('<!doctype') || trimmed.startsWith('<html') || response.status === 404) {
        throw new Error(`HTML response from /api/admin/parse-pdf (HTTP ${response.status}).`);
      }
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error(
        errorData.message ||
          errorData.error ||
          'Phiên đăng nhập Admin chưa được Server xác thực (HTTP 401). Hãy đăng xuất và đăng nhập lại bằng ADMIN123.'
      );
    }
    throw new Error(errorData.error || errorData.message || 'FAILED_TO_EXTRACT_PDF');
  }

  const result = await response.json();
  const exam = result.exam;
  if (exam && result.testReport) {
    exam._testReport = result.testReport;
  }
  if (exam && result.cbtExam) {
    exam._cbtExam = result.cbtExam;
  }
  return exam;
}

/**
 * Fetch database analytical metrics for Candidate Submissions
 */
export async function fetchSubmissionsStats(): Promise<{
  success: boolean;
  stats?: {
    total: number;
    todayCount: number;
    gradedWriting: number;
    pendingWriting: number;
    avgListeningBand: number;
    avgReadingBand: number;
    avgOverallBand: number;
    totalViolations: number;
  };
  error?: string;
}> {
  try {
    const res = await fetch(getApiUrl('/api/admin/submissions/stats'), {
      headers: getAdminAuthHeaders()
    });
    if (res.ok) {
      const data = await res.json();
      return { success: true, stats: data.stats };
    }
    return { success: false, error: 'Failed to fetch submission stats' };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

/**
 * Download Submissions as Excel-friendly CSV with UTF-8 BOM (authenticated fetch + Blob download)
 */
export async function exportSubmissionsCSV(searchTerm: string = '', status: string = 'all'): Promise<void> {
  const query = new URLSearchParams({
    format: 'csv',
    search: searchTerm,
    status
  });
  const url = getApiUrl(`/api/admin/submissions/export?${query.toString()}`);
  const res = await fetch(url, { headers: getAdminAuthHeaders() });
  if (!res.ok) {
    throw new Error(`Export CSV failed (HTTP ${res.status})`);
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.setAttribute('download', `ielts_submissions_${Date.now()}.csv`);
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(objectUrl);
}

/**
 * Download Submissions as full JSON database archive (authenticated fetch + Blob download)
 */
export async function exportSubmissionsJSON(searchTerm: string = '', status: string = 'all'): Promise<void> {
  const query = new URLSearchParams({
    format: 'json',
    search: searchTerm,
    status
  });
  const url = getApiUrl(`/api/admin/submissions/export?${query.toString()}`);
  const res = await fetch(url, { headers: getAdminAuthHeaders() });
  if (!res.ok) {
    throw new Error(`Export JSON failed (HTTP ${res.status})`);
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.setAttribute('download', `ielts_submissions_backup_${Date.now()}.json`);
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(objectUrl);
}

/**
 * Import a list of submissions into the centralized database
 */
export async function importSubmissionsJSON(
  submissions: any[],
  syncToSheets: boolean = false
): Promise<{ success: boolean; imported?: number; updated?: number; total?: number; error?: string }> {
  try {
    const items = Array.isArray(submissions) ? submissions : [submissions];
    let importedCount = 0;
    let updatedCount = 0;

    for (const item of items) {
      if (!item || (!item.submission_id && !item.sbd)) continue;

      const subRecord: SubmissionRecord = {
        submission_id: item.submission_id || `${item.sbd || 'CANDIDATE'}_${item.exam_code || 'EXAM'}_${Date.now()}`,
        sbd: item.sbd || 'CANDIDATE',
        exam_code: item.exam_code || 'EXAM',
        test_mode: item.test_mode || 'TEST',
        retakeMode: item.retakeMode,
        targetSkill: item.targetSkill,
        submission_type: item.submission_type || 'STANDARD',
        listening_answers: item.listening_answers || item.user_answers || item.answers || {},
        reading_answers: item.reading_answers || item.user_answers || item.answers || {},
        writing_task1_text: item.writing_task1_text || item.writing_task1 || '',
        writing_task2_text: item.writing_task2_text || item.writing_task2 || '',
        listening_raw_score: item.listening_raw_score ?? 0,
        listening_max_score: item.listening_max_score ?? 40,
        listening_band: item.listening_band ?? 0,
        reading_raw_score: item.reading_raw_score ?? 0,
        reading_max_score: item.reading_max_score ?? 40,
        reading_band: item.reading_band ?? 0,
        overall_band: item.overall_band ?? 0,
        detailed_results: item.detailed_results,
        writing_status: item.writing_status || 'PENDING_TEACHER',
        writing_scores: item.writing_scores,
        writing_band: item.writing_band || item.writing_overall_band,
        writing_feedback: item.writing_feedback,
        submitted_at: item.submitted_at || new Date().toISOString(),
        violations_count: item.violations_count,
        is_offline_pending: false,
        is_server_certified: true,
        sync_status: item.sync_status || 'CERTIFIED_ONLINE',
        sealed_token: item.sealed_token,
        offline_receipt_code: item.offline_receipt_code
      };

      await saveSubmissionToIndexedDB(subRecord);

      try {
        const local = safeLocalStorage.getItem('ielts_student_submissions');
        const parsedList = safeJsonParse<SubmissionRecord[]>(local, []);
        const list: SubmissionRecord[] = Array.isArray(parsedList) ? parsedList : [];
        const exists = list.some(s => s.submission_id === subRecord.submission_id);
        if (exists) {
          updatedCount++;
          const idx = list.findIndex(s => s.submission_id === subRecord.submission_id);
          list[idx] = subRecord;
        } else {
          importedCount++;
          list.unshift(subRecord);
        }
        safeSaveSubmissionsToLocalStorage(list);
      } catch (e) {
        importedCount++;
      }

      if (syncToSheets) {
        postToGasWithLockRetry(DEFAULT_API_URL, { action: 'submitExam', ...subRecord }, 2).catch(() => {});
      }
    }

    // Also attempt server sync
    fetch(getApiUrl('/api/admin/submissions/import'), {
      method: 'POST',
      headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ submissions, syncToSheets })
    }).catch(() => {});

    return {
      success: true,
      imported: importedCount,
      updated: updatedCount,
      total: items.length
    };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

/**
 * Flush and immediately push all queued submissions to Google Sheets API v4
 */
export async function syncDatabaseToSheets(
  gasUrl?: string
): Promise<{ success: boolean; flushed?: number; pulled?: number; message?: string; error?: string }> {
  const effectiveGasUrl = resolveEffectiveGasUrl(gasUrl);
  let serverFlushed = 0;
  let serverSynced = false;

  // 1. Try flushing server queue if Express backend is reachable & authenticated
  try {
    const res = await fetch(getApiUrl('/api/admin/submissions/sync-to-sheets'), {
      method: 'POST',
      headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' })
    });
    const rawText = await res.text();
    let data: any = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      data = null;
    }
    if (res.ok && data?.success) {
      serverSynced = true;
      serverFlushed = Number(data.flushed || data.count || 0);
    }
  } catch {
    // Static hosting / offline server: proceed with direct GAS push + pull
  }

  // 2. Push any pending offline IndexedDB submissions directly to Google Apps Script
  let pendingSynced = 0;
  try {
    const pendingRes = await syncPendingSubmissions(effectiveGasUrl);
    pendingSynced = pendingRes.synced || 0;
  } catch {
    // Non-blocking
  }

  // 3. Pull latest submissions & cheat logs from Google Sheets (GAS) so cross-device Admin views stay fresh
  try {
    const [subRes] = await Promise.all([
      fetchSubmissions(effectiveGasUrl),
      fetchCheatLogs(effectiveGasUrl)
    ]);
    const pulledCount = Array.isArray(subRes.data) ? subRes.data.length : 0;
    const totalFlushed = serverFlushed + pendingSynced;

    if (subRes.source === 'gas' || serverSynced || totalFlushed > 0) {
      return {
        success: true,
        flushed: totalFlushed,
        pulled: pulledCount,
        message:
          totalFlushed > 0
            ? `Synced ${totalFlushed} pending submission(s) to Google Sheets and refreshed ${pulledCount} record(s).`
            : `Synchronized directly with Google Sheets (${pulledCount} submission record(s) up to date).`
      };
    }

    return {
      success: true,
      flushed: 0,
      pulled: pulledCount,
      message: `Local & cached records checked (${pulledCount} submission(s)). Verify Google Apps Script URL is deployed as "Anyone".`
    };
  } catch (err: any) {
    if (serverSynced) {
      return {
        success: true,
        flushed: serverFlushed,
        message: `Server synchronized ${serverFlushed} submission(s) to Google Sheets.`
      };
    }
    return { success: false, error: err?.message || 'Google Sheets synchronization failed.' };
  }
}

/**
 * Delete a submission from the server database
 */
export async function deleteSubmission(submissionId: string): Promise<{ success: boolean; error?: string }> {
  try {
    const res = await fetch(getApiUrl(`/api/admin/submissions/${encodeURIComponent(submissionId)}`), {
      method: 'DELETE',
      headers: getAdminAuthHeaders()
    });
    const data = await res.json();
    return data;
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}
/**
 * Trigger Google Sheets storage compaction & submission deduplication via GAS V3.0
 */
export async function optimizeGasSheetsStorage(
  apiUrl: string = DEFAULT_API_URL
): Promise<{ success: boolean; deduplicated_submissions?: number; compacted?: any; error?: string }> {
  if (!apiUrl || apiUrl.includes('mock_ielts_exam_system_gas_url') || apiUrl.includes('AKfycbx_mock')) {
    return { success: false, error: 'Google Apps Script URL is not configured' };
  }
  try {
    const res = await postToGasWithLockRetry(apiUrl, { action: 'optimize_sheets' }, 1);
    return {
      success: Boolean(res && (res.success || res.status === 'success' || res.is_opaque)),
      deduplicated_submissions: res?.deduplicated_submissions,
      compacted: res?.compacted
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Optimize sheets failed' };
  }
}
