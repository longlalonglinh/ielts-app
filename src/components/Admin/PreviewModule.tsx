import React, { useState, useEffect } from 'react';
import { ExamData } from '../../types';
import { 
  Eye, 
  Layers, 
  Clock, 
  Headphones, 
  BookOpen, 
  FileText, 
  CheckCircle, 
  Download, 
  Sparkles, 
  Music, 
  Check, 
  Image as ImageIcon,
  Sliders,
  Zap,
  RefreshCw,
  FileSpreadsheet,
  CheckCircle2,
  XCircle,
  Save as SaveIcon,
  Play,
  Lock,
  ArrowRight,
  FolderArchive,
  Copy,
  Plus,
  Trash2,
  Edit3
} from 'lucide-react';
import { VisualExamBuilder } from './VisualExamBuilder';
import { ReadingModule } from '../Student/ReadingModule';
import { ListeningModule } from '../Student/ListeningModule';
import { WritingModule } from '../Student/WritingModule';
import { 
  saveExamToIndexedDB, 
  getAllExamsFromIndexedDB, 
  deleteExamFromIndexedDB, 
  safeSaveExamListToLocalStorage, 
  safeSaveCurrentExamToLocalStorage 
} from '../../services/indexedDb';
import { saveExamToServerDb, saveExamWithSyncStatus, saveServerConfig, fetchServerConfig, postToGasWithLockRetry } from '../../services/api';
import { 
  getStoredSpreadsheetId, 
  setStoredSpreadsheetId, 
  extractSpreadsheetId, 
  testGvizConnection, 
  fetchExamViaGviz 
} from '../../services/gvizService';
import { sanitizeExamForSkills } from '../../utils/examUtils';

const BLANK_TEMPLATE: ExamData = {
  exam_code: 'NEW_EXAM',
  title: 'New IELTS Test Paper',
  exam_type: 'full_test',
  skills: ['listening', 'reading', 'writing'],
  duration_mins: 150,
  passages: [
    { passage_index: 1, title: 'Passage 1', text: '', questions: [] }
  ],
  questions: []
};

interface PreviewModuleProps {
  initialExamData?: ExamData;
  onSaveToGas?: (examData: ExamData) => void;
  gasUrl?: string;
}

export const PreviewModule: React.FC<PreviewModuleProps> = ({
  initialExamData,
  onSaveToGas,
  gasUrl
}) => {
  const currentInitial = initialExamData || BLANK_TEMPLATE;
  const [exam, setExam] = useState<ExamData>(currentInitial);
  const [builderInitialExam, setBuilderInitialExam] = useState<ExamData>(currentInitial);
  const [activeTab, setActiveTab] = useState<'builder' | 'cbt_preview' | 'vault' | 'preview'>('builder');
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saveFeedback, setSaveFeedback] = useState<{ type: 'success' | 'warning' | 'error'; message: string } | null>(null);
  const [copied, setCopied] = useState(false);

  // Sync if prop initialExamData changes externally
  useEffect(() => {
    if (initialExamData && initialExamData.exam_code !== builderInitialExam.exam_code) {
      setExam(initialExamData);
      setBuilderInitialExam(initialExamData);
    }
  }, [initialExamData?.exam_code]);

  // Local Exam Repository / Vault States
  const [vaultExams, setVaultExams] = useState<ExamData[]>([]);
  const [deleteConfirmExamCode, setDeleteConfirmExamCode] = useState<string | null>(null);

  // Live CBT Preview States
  const [previewSkillTab, setPreviewSkillTab] = useState<'reading' | 'listening' | 'writing'>('reading');
  const [previewUserAnswers, setPreviewUserAnswers] = useState<Record<string, string>>({});
  const [previewTask1, setPreviewTask1] = useState<string>('');
  const [previewTask2, setPreviewTask2] = useState<string>('');

  // GViz Speed Test State
  const [spreadsheetIdInput, setSpreadsheetIdInput] = useState<string>('');
  const [isTestingGviz, setIsTestingGviz] = useState<boolean>(false);
  const [isSavingGvizId, setIsSavingGvizId] = useState<boolean>(false);
  const [gvizSaveSuccess, setGvizSaveSuccess] = useState<boolean>(false);
  const [gvizSpeedResult, setGvizSpeedResult] = useState<{
    success: boolean;
    latencyMs: number;
    message: string;
    examsFound: number;
  } | null>(null);

  useEffect(() => {
    const localId = getStoredSpreadsheetId();
    if (localId) {
      setSpreadsheetIdInput(localId);
    }
    fetchServerConfig().then((cfg) => {
      const remoteSheetId = (cfg?.spreadsheet_id || cfg?.effective_spreadsheet_id || '').trim();
      if (remoteSheetId) {
        setSpreadsheetIdInput(remoteSheetId);
        setStoredSpreadsheetId(remoteSheetId);
      }
    }).catch(() => {});
  }, []);

  const extractedSheetId = extractSpreadsheetId(spreadsheetIdInput);

  const handleSaveSpreadsheetId = async () => {
    setIsSavingGvizId(true);
    setGvizSaveSuccess(false);
    try {
      if (extractedSheetId) {
        setStoredSpreadsheetId(extractedSheetId);
        await saveServerConfig({ spreadsheet_id: extractedSheetId });
      } else {
        setStoredSpreadsheetId('');
        await saveServerConfig({ spreadsheet_id: '' });
      }
      setGvizSaveSuccess(true);
      setTimeout(() => setGvizSaveSuccess(false), 2500);
    } finally {
      setIsSavingGvizId(false);
    }
  };

  const handleRunGvizSpeedTest = async () => {
    if (!extractedSheetId) {
      setGvizSpeedResult({
        success: false,
        latencyMs: 0,
        message: 'Please enter a valid Google Spreadsheet ID or URL.',
        examsFound: 0
      });
      return;
    }

    setIsTestingGviz(true);
    setGvizSpeedResult(null);

    try {
      const connResult = await testGvizConnection(extractedSheetId);
      const examResult = await fetchExamViaGviz(extractedSheetId, exam.exam_code || 'TEST01');
      const latency = examResult.latencyMs || connResult.latencyMs;

      setGvizSpeedResult({
        success: connResult.success,
        latencyMs: latency,
        message: connResult.success 
          ? `GViz responded in ${latency}ms (<200ms Edge CDN). ${connResult.examsFound} exams available in sheet.`
          : connResult.message,
        examsFound: connResult.examsFound
      });
    } catch (err: any) {
      setGvizSpeedResult({
        success: false,
        latencyMs: 0,
        message: `GViz connection error: ${err.message}`,
        examsFound: 0
      });
    } finally {
      setIsTestingGviz(false);
    }
  };

  // Vault Management
  const loadVaultExams = async () => {
    try {
      const idbExams = await getAllExamsFromIndexedDB();
      const localRaw = localStorage.getItem('ielts_saved_exams');
      let localList: ExamData[] = localRaw ? JSON.parse(localRaw) : [];
      if (!Array.isArray(localList)) localList = [];

      const map = new Map<string, ExamData>();
      localList.forEach(e => { if (e && e.exam_code) map.set(e.exam_code.toUpperCase(), e); });
      idbExams.forEach(e => { if (e && e.exam_code) map.set(e.exam_code.toUpperCase(), e); });

      setVaultExams(Array.from(map.values()));
    } catch (e) {
      console.warn('loadVaultExams error:', e);
    }
  };

  useEffect(() => {
    loadVaultExams();
  }, []);

  const handleDuplicateExamInVault = async (targetExam: ExamData) => {
    const cloneCode = `${targetExam.exam_code}_COPY`;
    const clonedExam: ExamData = {
      ...JSON.parse(JSON.stringify(targetExam)),
      exam_code: cloneCode,
      title: `${targetExam.title} (Copy)`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };
    await handleSaveExam(clonedExam);
    await loadVaultExams();
  };

  const handleDeleteExamInVault = async (codeToDelete: string) => {
    await deleteExamFromIndexedDB(codeToDelete);
    try {
      const existingRaw = localStorage.getItem('ielts_saved_exams');
      let existingList: ExamData[] = existingRaw ? JSON.parse(existingRaw) : [];
      if (Array.isArray(existingList)) {
        const filtered = existingList.filter(e => e.exam_code?.toUpperCase() !== codeToDelete.toUpperCase());
        safeSaveExamListToLocalStorage(filtered);
      }
    } catch (e) {}
    setDeleteConfirmExamCode(null);
    await loadVaultExams();
  };

  const handleCreateNewBlankExam = () => {
    const newCode = `EXAM_${Date.now().toString().slice(-4)}`;
    const blank: ExamData = {
      ...BLANK_TEMPLATE,
      exam_code: newCode,
      title: `IELTS Test Paper ${newCode}`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };
    setExam(blank);
    setBuilderInitialExam(blank);
    setActiveTab('builder');
  };

  // Handle save from VisualExamBuilder
  const handleSaveExam = async (updatedExam: ExamData) => {
    const sanitizedExam = sanitizeExamForSkills(updatedExam);
    setExam(sanitizedExam);
    setSaveStatus('saving');
    setSaveFeedback(null);

    // Dual persist in IndexedDB
    await saveExamToIndexedDB(sanitizedExam);

    // Save to Centralized Server Database & relay published exam to Google Sheets
    const srvRes = await saveExamWithSyncStatus(sanitizedExam, gasUrl);

    // Dual persist in localStorage (stripped of heavy base64 to avoid 5MB quota limit)
    try {
      const existingRaw = localStorage.getItem('ielts_saved_exams');
      let existingList: ExamData[] = existingRaw ? JSON.parse(existingRaw) : [];
      if (!Array.isArray(existingList)) existingList = [];
      const idx = existingList.findIndex(e => e.exam_code === sanitizedExam.exam_code);
      if (idx >= 0) {
        existingList[idx] = sanitizedExam;
      } else {
        existingList.push(sanitizedExam);
      }
      safeSaveExamListToLocalStorage(existingList);
      safeSaveCurrentExamToLocalStorage(sanitizedExam);
    } catch (err) {
      console.warn('Could not save exam to localStorage:', err);
    }

    if (onSaveToGas) {
      onSaveToGas(sanitizedExam);
    }

    if (srvRes.ok) {
      if (srvRes.is_draft) {
        setSaveStatus('saved');
        setSaveFeedback({
          type: 'warning',
          message: `Đã lưu bản Nháp [${sanitizedExam.exam_code}] trên Server. Học sinh chưa vào làm được và Google Sheet chưa ghi — hãy bấm "Publish for Students" để xuất bản.`
        });
      } else if (srvRes.sheets_synced) {
        setSaveStatus('saved');
        setSaveFeedback({
          type: 'success',
          message: `Đã xuất bản [${sanitizedExam.exam_code}] lên Server và đồng bộ thành công vào Google Sheets (EXAMS & QUESTIONS)!`
        });
      } else {
        setSaveStatus('error');
        setSaveFeedback({
          type: 'warning',
          message: `Đã xuất bản [${sanitizedExam.exam_code}] trên Server (học sinh mọi máy đã làm bài được), NHƯNG chưa ghi được lên Google Sheets: ${srvRes.sheets_error || 'Kiểm tra lại URL/phiên bản GAS Backend.'}`
        });
      }
      setTimeout(() => setSaveStatus('idle'), 3500);
      return;
    }

    // Fallback when running as Pure Static SPA without Express server
    const isDraft = sanitizedExam.status === 'draft' || Boolean(sanitizedExam.is_draft);
    if (isDraft) {
      setSaveStatus('saved');
      setSaveFeedback({
        type: 'warning',
        message: `Đã lưu bản Nháp [${sanitizedExam.exam_code}] cục bộ. Bấm "Publish for Students" để đẩy lên Google Sheets.`
      });
      setTimeout(() => setSaveStatus('idle'), 3000);
      return;
    }

    try {
      if (gasUrl && !gasUrl.includes('AKfycbx_mock')) {
        const gasRes = await postToGasWithLockRetry(gasUrl, {
          action: 'upload_exam',
          exam_data: sanitizedExam
        }, 2);
        if (gasRes && !gasRes.is_opaque && (gasRes.success === true || gasRes.status === 'success')) {
          setSaveStatus('saved');
          setSaveFeedback({
            type: 'success',
            message: `Đã gửi đề [${sanitizedExam.exam_code}] lên Google Sheets thành công!`
          });
        } else {
          setSaveStatus('error');
          setSaveFeedback({
            type: 'warning',
            message: gasRes?.is_opaque
              ? `Đã gửi [${sanitizedExam.exam_code}] qua chế độ no-cors nhưng trình duyệt không đọc được xác nhận từ Google Sheets (kiểm tra quyền Web App "Anyone" và bản GAS V3.0).`
              : `Google Sheets báo lỗi: ${gasRes?.error || gasRes?.message || 'Không thể ghi đề'}`
          });
        }
      } else {
        setSaveStatus('error');
        setSaveFeedback({
          type: 'warning',
          message: 'Chưa kết nối Server và chưa cấu hình Google Apps Script URL hợp lệ.'
        });
      }
    } catch (err: any) {
      setSaveStatus('error');
      setSaveFeedback({
        type: 'error',
        message: `Lỗi kết nối Google Sheets: ${err?.message || 'Network error'}`
      });
    } finally {
      setTimeout(() => setSaveStatus('idle'), 3500);
    }
  };

  const handleDownloadJson = () => {
    const jsonStr = JSON.stringify(exam, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${exam.exam_code || 'IELTS_EXAM'}_data.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const totalListeningQuestions = exam.listening_questions?.length || (exam.questions || []).filter(q => q.section === 'listening').length;
  const totalReadingQuestions = (exam.passages || []).reduce((acc, p) => acc + (p.questions?.length || 0), 0) || (exam.questions || []).filter(q => q.section === 'reading').length;
  const totalPassages = exam.passages?.length || 3;

  return (
    <div className="space-y-6">
      
      {/* Top Header & Tab Navigation */}
      <div className="bg-white border border-purple-100/80 rounded-3xl p-6 shadow-xl shadow-purple-950/5 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-black px-3 py-1 rounded-full bg-purple-100 text-[#503A7A] uppercase tracking-wider">
              Administration
            </span>
            <span className="text-xs font-bold text-[#7C68A5]">
              Schema Standardized
            </span>
          </div>
          <h2 className="text-lg font-black text-[#3C2A63] mt-2 flex items-center gap-2">
            Exam Configuration: {exam.exam_code} - {exam.title}
          </h2>
          <p className="text-xs text-[#7C68A5] font-medium mt-0.5">
            Manage passages with nested questions, audio streams, and validate via Zod schema.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Tabs: Visual Builder Form vs Preview */}
          <div className="bg-[#E2DDEC] p-1 rounded-2xl flex items-center gap-1 flex-wrap">
            <button
              type="button"
              onClick={() => setActiveTab('builder')}
              className={`px-4 py-2 rounded-xl text-xs font-extrabold transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'builder'
                  ? 'bg-[#6B51A5] text-white shadow-md'
                  : 'text-[#3C2A63] hover:text-[#503A7A]'
              }`}
            >
              <Sliders className="w-3.5 h-3.5" />
              <span>Visual Builder Form</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('cbt_preview')}
              className={`px-4 py-2 rounded-xl text-xs font-extrabold transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'cbt_preview'
                  ? 'bg-[#6B51A5] text-white shadow-md'
                  : 'text-[#3C2A63] hover:text-[#503A7A]'
              }`}
            >
              <Play className="w-3.5 h-3.5" />
              <span>Student CBT Preview</span>
            </button>

            <button
              type="button"
              onClick={() => {
                loadVaultExams();
                setActiveTab('vault');
              }}
              className={`px-4 py-2 rounded-xl text-xs font-extrabold transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'vault'
                  ? 'bg-[#6B51A5] text-white shadow-md'
                  : 'text-[#3C2A63] hover:text-[#503A7A]'
              }`}
            >
              <FolderArchive className="w-3.5 h-3.5" />
              <span>Exam Vault ({vaultExams.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('preview')}
              className={`px-4 py-2 rounded-xl text-xs font-extrabold transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'preview'
                  ? 'bg-[#6B51A5] text-white shadow-md'
                  : 'text-[#3C2A63] hover:text-[#503A7A]'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Overview &amp; Audit JSON</span>
            </button>
          </div>

          {/* Quick Publish / Unpublish Toggle */}
          <button
            type="button"
            onClick={async () => {
              const isCurrentlyDraft = exam.status === 'draft' || exam.is_draft;
              const newStatus: 'draft' | 'published' = isCurrentlyDraft ? 'published' : 'draft';
              const updatedExam: ExamData = {
                ...exam,
                status: newStatus,
                is_draft: newStatus === 'draft',
                updated_at: new Date().toISOString()
              };
              await handleSaveExam(updatedExam);
            }}
            className={`px-3.5 py-2 rounded-2xl text-xs font-black transition flex items-center gap-1.5 cursor-pointer shadow-xs ${
              exam.status === 'draft' || exam.is_draft
                ? 'bg-gradient-to-r from-emerald-600 to-teal-700 hover:from-emerald-700 text-white shadow-emerald-950/10'
                : 'bg-amber-100 hover:bg-amber-200 text-amber-950 border border-amber-300'
            }`}
            title={exam.status === 'draft' || exam.is_draft ? "Publish exam so students can enter the test room" : "Revert exam to draft mode"}
          >
            {exam.status === 'draft' || exam.is_draft ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Publish for Students</span>
              </>
            ) : (
              <>
                <Lock className="w-3.5 h-3.5 text-amber-700" />
                <span>Revert to Draft</span>
              </>
            )}
          </button>

          <button
            onClick={handleDownloadJson}
            className="px-3.5 py-2 bg-[#F8F6FC] hover:bg-[#E2DDEC] text-[#3C2A63] border border-purple-200 rounded-2xl text-xs font-black flex items-center gap-1.5 transition cursor-pointer"
            title="Download standardized JSON file"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export .json</span>
          </button>
        </div>
      </div>

      {/* Honest Server & Google Sheets Sync Feedback Banner */}
      {saveFeedback && (
        <div className={`p-4 rounded-2xl border text-xs font-semibold flex items-start justify-between gap-3 ${
          saveFeedback.type === 'success'
            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
            : saveFeedback.type === 'warning'
            ? 'bg-amber-50 border-amber-300 text-amber-950'
            : 'bg-rose-50 border-rose-200 text-rose-900'
        }`}>
          <div className="flex items-start gap-2">
            {saveFeedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <XCircle className={`w-4 h-4 shrink-0 mt-0.5 ${saveFeedback.type === 'warning' ? 'text-amber-600' : 'text-rose-600'}`} />
            )}
            <span className="leading-relaxed">{saveFeedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setSaveFeedback(null)}
            className="text-xs font-black opacity-60 hover:opacity-100 px-1.5 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* ACTIVE TAB 1: VISUAL EXAM BUILDER (Preserve Form State via CSS hidden) */}
      <div className={activeTab === 'builder' ? 'block' : 'hidden'}>
        <VisualExamBuilder
          initialExamData={builderInitialExam}
          onSaveExam={handleSaveExam}
          onDraftChange={(liveDraft) => setExam(liveDraft)}
          isSaving={saveStatus === 'saving'}
        />
      </div>

      {/* ACTIVE TAB 2: LIVE CBT STUDENT PREVIEW */}
      {activeTab === 'cbt_preview' && (
        <div className="space-y-4">
          {/* Skill Selector Navigation Bar for Preview */}
          <div className="bg-white border border-purple-100 rounded-3xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-black text-[#3C2A63] flex items-center gap-1.5">
                <Play className="w-4 h-4 text-[#6B51A5]" />
                <span>Student CBT Exam Simulation:</span>
              </span>
              <span className="text-[11px] font-bold text-[#7C68A5]">
                {exam.exam_code} - {exam.title}
              </span>
            </div>

            <div className="flex items-center gap-2">
              {(!exam.skills || exam.skills.includes('reading')) && (
                <button
                  type="button"
                  onClick={() => setPreviewSkillTab('reading')}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                    previewSkillTab === 'reading'
                      ? 'bg-[#6B51A5] text-white shadow-xs'
                      : 'bg-[#F5F2F9] text-[#503A7A] hover:bg-[#E2DDEC]'
                  }`}
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>Reading ({totalReadingQuestions} Qs)</span>
                </button>
              )}

              {(!exam.skills || exam.skills.includes('listening')) && (
                <button
                  type="button"
                  onClick={() => setPreviewSkillTab('listening')}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                    previewSkillTab === 'listening'
                      ? 'bg-[#6B51A5] text-white shadow-xs'
                      : 'bg-[#F5F2F9] text-[#503A7A] hover:bg-[#E2DDEC]'
                  }`}
                >
                  <Headphones className="w-3.5 h-3.5" />
                  <span>Listening ({totalListeningQuestions} Qs)</span>
                </button>
              )}

              {(!exam.skills || exam.skills.includes('writing')) && (
                <button
                  type="button"
                  onClick={() => setPreviewSkillTab('writing')}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                    previewSkillTab === 'writing'
                      ? 'bg-[#6B51A5] text-white shadow-xs'
                      : 'bg-[#F5F2F9] text-[#503A7A] hover:bg-[#E2DDEC]'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Writing (Task 1 &amp; 2)</span>
                </button>
              )}
            </div>
          </div>

          {/* Module Canvas Rendering */}
          <div className="rounded-3xl overflow-hidden border border-purple-200/80 shadow-md">
            {previewSkillTab === 'reading' && (
              <ReadingModule
                passages={exam.passages}
                passageText={exam.passage_text || exam.reading_passage}
                passageTitle={exam.passage_title || exam.reading_passage_title}
                questions={exam.reading_questions || (exam.questions || []).filter(q => q.section === 'reading')}
                userAnswers={previewUserAnswers}
                onAnswerChange={(qId, val) => setPreviewUserAnswers(prev => ({ ...prev, [qId]: val }))}
                examCode={exam.exam_code}
                candidateId="TEACHER_PREVIEW"
                isPreview={true}
              />
            )}

            {previewSkillTab === 'listening' && (
              <ListeningModule
                audioUrl={exam.audio_url || ''}
                audioTitle={exam.audio_title || exam.title}
                questions={exam.listening_questions || (exam.questions || []).filter(q => q.section === 'listening')}
                userAnswers={previewUserAnswers}
                onAnswerChange={(qId, val) => setPreviewUserAnswers(prev => ({ ...prev, [qId]: val }))}
                examCode={exam.exam_code}
                candidateId="TEACHER_PREVIEW"
                isPreview={true}
              />
            )}

            {previewSkillTab === 'writing' && (
              <WritingModule
                task1Prompt={exam.writing_task1_prompt || exam.writing_prompt}
                task1Image={exam.writing_task1_image || exam.image_url}
                image_url={exam.writing_task1_image || exam.image_url}
                imageUrl={exam.writing_task1_image || exam.image_url}
                task2Prompt={exam.writing_task2_prompt}
                tasks={exam.writing_tasks}
                task1Text={previewTask1}
                task2Text={previewTask2}
                onTask1Change={setPreviewTask1}
                onTask2Change={setPreviewTask2}
                examCode={exam.exam_code}
                candidateId="TEACHER_PREVIEW"
                testMode="PRACTICE"
              />
            )}
          </div>
        </div>
      )}

      {/* ACTIVE TAB 3: LOCAL EXAM VAULT / REPOSITORY */}
      {activeTab === 'vault' && (
        <div className="space-y-5">
          <div className="bg-white border border-purple-100 rounded-3xl p-5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-black text-[#3C2A63] flex items-center gap-2">
                <FolderArchive className="w-4 h-4 text-[#6B51A5]" />
                <span>Local Exam Vault &amp; Repository</span>
              </h3>
              <p className="text-xs text-[#7C68A5] font-medium mt-0.5">
                All test papers stored offline in IndexedDB and LocalStorage across all skills.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCreateNewBlankExam}
                className="px-4 py-2 bg-[#6B51A5] hover:bg-[#583F8F] text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer shadow-md shadow-purple-900/10"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>New Blank Exam Paper</span>
              </button>

              <button
                type="button"
                onClick={loadVaultExams}
                className="p-2 bg-[#F8F6FC] hover:bg-[#E2DDEC] text-[#503A7A] rounded-xl border border-purple-200 transition cursor-pointer"
                title="Refresh exam list"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Exam Grid Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {vaultExams.length === 0 ? (
              <div className="col-span-full p-8 text-center bg-white rounded-3xl border border-dashed border-purple-200 text-xs text-[#7C68A5] italic">
                No exams found in offline storage. Click "New Blank Exam Paper" to create one.
              </div>
            ) : (
              vaultExams.map((vExam) => {
                const isCurrent = vExam.exam_code?.toUpperCase() === exam.exam_code?.toUpperCase();
                const vReadingCount = (vExam.passages || []).reduce((acc, p) => acc + (p.questions?.length || 0), 0) || (vExam.questions || []).filter(q => q.section === 'reading').length;
                const vListeningCount = vExam.listening_questions?.length || (vExam.questions || []).filter(q => q.section === 'listening').length;

                return (
                  <div
                    key={vExam.exam_code}
                    className={`bg-white rounded-3xl border p-5 space-y-4 transition shadow-xs flex flex-col justify-between ${
                      isCurrent
                        ? 'border-[#6B51A5] ring-2 ring-purple-300/40 bg-purple-50/20'
                        : 'border-purple-100/90 hover:border-purple-300'
                    }`}
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-extrabold px-2.5 py-1 rounded-xl bg-purple-100 text-[#503A7A]">
                          {vExam.exam_code}
                        </span>
                        <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full border ${
                          vExam.status === 'published' && !vExam.is_draft
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : 'bg-amber-50 text-amber-800 border-amber-200'
                        }`}>
                          {vExam.status === 'published' && !vExam.is_draft ? 'PUBLISHED' : 'DRAFT'}
                        </span>
                      </div>

                      <h4 className="text-sm font-black text-[#3C2A63] line-clamp-1">
                        {vExam.title}
                      </h4>

                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold text-[#7C68A5]">
                        <span className="bg-[#FAF8FE] px-2 py-0.5 rounded-lg border border-purple-100">
                          ⏱️ {vExam.duration_mins || 150}m
                        </span>
                        {(!vExam.skills || vExam.skills.includes('reading')) && (
                          <span className="bg-[#FAF8FE] px-2 py-0.5 rounded-lg border border-purple-100">
                            📖 {vReadingCount} Qs
                          </span>
                        )}
                        {(!vExam.skills || vExam.skills.includes('listening')) && (
                          <span className="bg-[#FAF8FE] px-2 py-0.5 rounded-lg border border-purple-100">
                            🎧 {vListeningCount} Qs
                          </span>
                        )}
                        {(!vExam.skills || vExam.skills.includes('writing')) && (
                          <span className="bg-[#FAF8FE] px-2 py-0.5 rounded-lg border border-purple-100">
                            ✍️ Task 1 &amp; 2
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="pt-2 border-t border-purple-100 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setExam(vExam);
                          setBuilderInitialExam(vExam);
                          setActiveTab('builder');
                        }}
                        className="flex-1 py-1.5 px-3 bg-[#6B51A5] hover:bg-[#583F8F] text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>Edit</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDuplicateExamInVault(vExam)}
                        className="p-1.5 bg-[#FAF8FE] hover:bg-purple-100 text-[#503A7A] rounded-xl border border-purple-200 transition cursor-pointer"
                        title="Duplicate exam paper"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => setDeleteConfirmExamCode(vExam.exam_code)}
                        className="p-1.5 bg-rose-50 hover:bg-rose-100 text-rose-600 rounded-xl border border-rose-200 transition cursor-pointer"
                        title="Delete exam paper"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal for Exam Vault */}
      {deleteConfirmExamCode && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-purple-200 rounded-3xl p-6 max-w-sm w-full space-y-4 shadow-2xl">
            <div className="flex items-center gap-3 text-rose-600">
              <div className="p-2.5 bg-rose-100 rounded-2xl">
                <Trash2 className="w-5 h-5 text-rose-600" />
              </div>
              <div>
                <h4 className="text-sm font-black text-[#3C2A63]">Delete Exam Paper</h4>
                <p className="text-xs text-[#7C68A5] font-mono">{deleteConfirmExamCode}</p>
              </div>
            </div>

            <p className="text-xs text-[#503A7A] leading-relaxed">
              Are you sure you want to delete exam <strong>{deleteConfirmExamCode}</strong> from offline storage? This action cannot be undone.
            </p>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteConfirmExamCode(null)}
                className="px-4 py-2 bg-[#F5F2F9] text-[#503A7A] rounded-xl text-xs font-bold hover:bg-[#E2DDEC] transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleDeleteExamInVault(deleteConfirmExamCode)}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-bold transition cursor-pointer shadow-sm shadow-rose-900/20"
              >
                Delete Exam
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ACTIVE TAB 2: OVERVIEW & AUDIT */}
      {activeTab === 'preview' && (
        <div className="space-y-6">
          
          {/* Key Statistics Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="bg-white border border-purple-100/80 rounded-2xl p-4 shadow-sm flex items-center space-x-3">
              <div className="w-10 h-10 rounded-xl bg-purple-100 flex items-center justify-center text-[#6B51A5]">
                <Clock className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[11px] font-extrabold text-[#7C68A5] uppercase tracking-wider">Exam Duration</p>
                <p className="text-base font-black text-[#3C2A63]">{exam.duration_mins || 150} mins</p>
              </div>
            </div>

            <div className="bg-white border border-purple-100/80 rounded-2xl p-4 shadow-sm flex items-center space-x-3">
              <div className="w-10 h-10 rounded-xl bg-purple-100 flex items-center justify-center text-[#6B51A5]">
                <Headphones className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[11px] font-extrabold text-[#7C68A5] uppercase tracking-wider">Listening Items</p>
                <p className="text-base font-black text-[#3C2A63]">{totalListeningQuestions} Questions</p>
              </div>
            </div>

            <div className="bg-white border border-purple-100/80 rounded-2xl p-4 shadow-sm flex items-center space-x-3">
              <div className="w-10 h-10 rounded-xl bg-purple-100 flex items-center justify-center text-[#6B51A5]">
                <BookOpen className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[11px] font-extrabold text-[#7C68A5] uppercase tracking-wider">Reading Items</p>
                <p className="text-base font-black text-[#3C2A63]">{totalReadingQuestions} Questions</p>
              </div>
            </div>

            <div className="bg-white border border-purple-100/80 rounded-2xl p-4 shadow-sm flex items-center space-x-3">
              <div className="w-10 h-10 rounded-xl bg-purple-100 flex items-center justify-center text-[#6B51A5]">
                <FileText className="w-5 h-5" />
              </div>
              <div>
                <p className="text-[11px] font-extrabold text-[#7C68A5] uppercase tracking-wider">Reading Passages</p>
                <p className="text-base font-black text-[#3C2A63]">{totalPassages} Passages</p>
              </div>
            </div>
          </div>

          {/* Google Visualization API (GViz/TQ) Edge Connection & Speed Test */}
          <div className="bg-white border border-purple-100/90 rounded-3xl p-6 shadow-xl shadow-purple-950/5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-purple-100 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-purple-100 text-[#6B51A5] rounded-xl">
                  <Zap className="w-5 h-5 text-amber-500" />
                </div>
                <div>
                  <h3 className="text-xs font-black text-[#3C2A63] uppercase tracking-wider flex items-center gap-2">
                    <span>Google Visualization API (GViz / TQ) Connection</span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full font-extrabold bg-emerald-100 text-emerald-800 border border-emerald-300">
                      Edge CDN &lt;200ms
                    </span>
                  </h3>
                  <p className="text-[11px] text-[#7C68A5]">
                    Direct extraction from Google Sheets, completely bypassing Apps Script runtime limits
                  </p>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <div className="md:col-span-8 space-y-1">
                <label className="text-[11px] font-bold text-[#503A7A] block">
                  Google Spreadsheet ID / URL:
                </label>
                <div className="relative">
                  <input
                    type="text"
                    value={spreadsheetIdInput}
                    onChange={(e) => setSpreadsheetIdInput(e.target.value)}
                    placeholder="https://docs.google.com/spreadsheets/d/.../edit or Spreadsheet ID"
                    className="w-full px-3.5 py-2.5 bg-[#F8F6FC] border border-purple-200 rounded-xl text-xs font-mono text-[#3C2A63] placeholder-[#7C68A5] focus:outline-none focus:ring-2 focus:ring-[#6B51A5]"
                  />
                  <FileSpreadsheet className="w-4 h-4 text-[#7C68A5] absolute right-3.5 top-3" />
                </div>
              </div>

              <div className="md:col-span-4 flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSaveSpreadsheetId}
                  disabled={isSavingGvizId}
                  className="flex-1 py-2.5 px-3 bg-[#E2DDEC] hover:bg-[#D5CEE4] text-[#3C2A63] font-bold text-xs rounded-xl border border-purple-200 transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <SaveIcon className="w-3.5 h-3.5 text-[#6B51A5]" />
                  <span>{gvizSaveSuccess ? 'Saved!' : 'Save ID'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleRunGvizSpeedTest}
                  disabled={isTestingGviz || !extractedSheetId}
                  className="flex-1 py-2.5 px-3 bg-[#6B51A5] hover:bg-[#583F8F] disabled:opacity-50 text-white font-black text-xs rounded-xl shadow-md transition flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isTestingGviz ? 'animate-spin' : ''}`} />
                  <span>{isTestingGviz ? 'Testing...' : 'Speed Test'}</span>
                </button>
              </div>
            </div>

            {extractedSheetId && (
              <div className="text-[11px] text-[#7C68A5] flex items-center gap-1.5">
                <span>Clean Spreadsheet ID:</span>
                <span className="font-mono text-[#503A7A] bg-purple-50 px-2 py-0.5 rounded border border-purple-200">
                  {extractedSheetId}
                </span>
              </div>
            )}

            {gvizSpeedResult && (
              <div className={`p-3.5 rounded-2xl border text-xs flex items-start gap-2.5 animate-fadeIn ${
                gvizSpeedResult.success
                  ? 'bg-emerald-50/80 border-emerald-200 text-emerald-950'
                  : 'bg-rose-50/80 border-rose-200 text-rose-950'
              }`}>
                {gvizSpeedResult.success ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                )}
                <div className="space-y-0.5">
                  <div className="font-black flex items-center gap-2">
                    <span>{gvizSpeedResult.success ? 'GViz Connected Successfully' : 'GViz Connection Failed'}</span>
                    {gvizSpeedResult.latencyMs > 0 && (
                      <span className={`text-[10px] font-mono px-2 py-0.5 rounded-full font-black border ${
                        gvizSpeedResult.latencyMs <= 200
                          ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                          : 'bg-amber-100 text-amber-800 border-amber-300'
                      }`}>
                        ⚡ {gvizSpeedResult.latencyMs}ms {gvizSpeedResult.latencyMs <= 200 ? '(<200ms)' : ''}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] opacity-90">{gvizSpeedResult.message}</p>
                </div>
              </div>
            )}
          </div>

          {/* Reading Passages Summary Audit */}
          <div className="bg-white border border-purple-100/80 rounded-3xl p-6 shadow-xl shadow-purple-950/5 space-y-4">
            <h3 className="text-xs font-extrabold text-[#6B51A5] uppercase tracking-wider flex items-center gap-2">
              <BookOpen className="w-4 h-4" />
              <span>Academic Reading Standardized Passages ({exam.passages?.length || 0})</span>
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {(exam.passages || []).map((passage) => (
                <div
                  key={passage.passage_index}
                  className="p-4 bg-[#F8F6FC] rounded-2xl border border-purple-100 space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-black px-2 py-0.5 rounded-md bg-[#6B51A5] text-white">
                      Passage {passage.passage_index}
                    </span>
                    <span className="text-xs font-bold text-[#503A7A]">
                      {passage.questions?.length || 0} Questions
                    </span>
                  </div>
                  <h4 className="text-xs font-black text-[#3C2A63] line-clamp-2">
                    {passage.title}
                  </h4>
                  <p className="text-[11px] text-[#7C68A5] line-clamp-3 font-serif">
                    {passage.text}
                  </p>
                </div>
              ))}
            </div>
          </div>

          {/* Audio Stream Player */}
          {Boolean(exam.audio_url && exam.audio_url.trim()) && (
            <div className="bg-white border border-purple-100/80 rounded-3xl p-6 shadow-xl shadow-purple-950/5 space-y-3">
              <h3 className="text-xs font-extrabold text-[#6B51A5] uppercase tracking-wider flex items-center gap-2">
                <Music className="w-4 h-4" />
                <span>Audio Stream Player: {exam.audio_title || 'IELTS Listening Audio'}</span>
              </h3>
              <audio controls className="w-full rounded-xl" src={exam.audio_url.trim()}>
                Your browser does not support audio.
              </audio>
            </div>
          )}

          {/* Writing Prompts Audit */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="bg-white border border-purple-100/80 rounded-3xl p-6 shadow-xl shadow-purple-950/5 space-y-3">
              <h3 className="text-xs font-extrabold text-[#6B51A5] uppercase tracking-wider flex items-center gap-2">
                <FileText className="w-4 h-4" />
                <span>Writing Task 1 Prompt</span>
              </h3>
              <p className="text-xs text-[#3C2A63] leading-relaxed">
                {exam.writing_task1_prompt || 'No Task 1 prompt defined.'}
              </p>
              {Boolean(exam.writing_task1_image && exam.writing_task1_image.trim()) && (
                <div className="mt-2 rounded-xl overflow-hidden border border-purple-100 max-h-40">
                  <img
                    src={exam.writing_task1_image.trim()}
                    alt="Task 1 Graph"
                    className="w-full h-full object-contain"
                    referrerPolicy="no-referrer"
                  />
                </div>
              )}
            </div>

            <div className="bg-white border border-purple-100/80 rounded-3xl p-6 shadow-xl shadow-purple-950/5 space-y-3">
              <h3 className="text-xs font-extrabold text-[#6B51A5] uppercase tracking-wider flex items-center gap-2">
                <FileText className="w-4 h-4" />
                <span>Writing Task 2 Prompt</span>
              </h3>
              <p className="text-xs text-[#3C2A63] leading-relaxed">
                {exam.writing_task2_prompt || 'No Task 2 prompt defined.'}
              </p>
            </div>
          </div>

        </div>
      )}

    </div>
  );
};
