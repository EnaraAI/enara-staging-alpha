
import { curriculumChanges } from '../services/curriculumChanges';
import { useUiDesign } from '../services/useUiDesign';
import React, { useState, useMemo, useEffect } from 'react';
import { 
  BookOpen, 
  Plus, 
  Upload, 
  Search,
  Filter,
  CheckCircle2,
  Clock,
  FileText,
  Users,
  Trash2,
  Edit2,
  X,
  Layers,
  ChevronDown,
  ChevronUp,
  Tag,
  Sparkles,
  Database,
  ShieldCheck,
  Archive,
  GraduationCap,
} from 'lucide-react';
import { Curriculum, Batch, Chapter, CourseInstance, Student } from '../types';
import { ChapterQuizEditor, normalizeQuiz, quizFingerprint, quizProblems } from '../components/ChapterQuizEditor';
import {
  fetchCurriculums,
  createCurriculum,
  updateCurriculum,
  deleteCurriculum,
  uploadChapterFile,
  fetchCurriculumClasses,
  setCurriculumClasses,
  fetchCurriculumFiles,
  fetchWorkspaceUsers,
  type CurriculumClassRow,
  type CurriculumFileRow,
  type WorkspaceUser,
  uploadChapterVideo,
  setChapterQuiz,
  generateChapterQuiz,
  fetchBatches,
  createBatch,
  updateBatch,
  deleteBatch,
  fetchCourseInstances,
  createCourseInstance,
  updateCourseInstance,
  deleteCourseInstance,
  assignStudentToCourseInstance,
  removeStudentFromCourseInstance,
  uploadCourseFile,
  ApiError,
  courseFileProblem,
  COURSE_FILE_TYPES,
  COURSE_FILE_HINT,
  fetchStudents,
  archiveBatch,
  archiveCourseInstance,
  fetchArchiveSettings,
  isHasStudentsError,
  removeStudentMembership,
  type ArchiveSettings,
} from '../services/apiService';
import { ArchivedGroupsPanel } from '../components/ArchivePanels';
import { toast } from '../services/toastService';
import { getSessionUser } from '../services/apiService';
import { staffPageAllowed } from '../services/roleRouting';

type CourseVisibility = 'student' | 'internal' | 'archived';
// The backend adds `visibility` to course instances; types.ts predates it.
type CourseInstanceRow = CourseInstance & { visibility?: CourseVisibility; instructorIds?: string[] };

// Lesson files the server accepts (backend utils/uploadSecurity): documents and audio up to
// 50 MB, videos (MP4 or WebM) up to 1 GB.
const DOC_TYPES = ['pdf', 'txt', 'docx', 'pptx', 'mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a'];
const VIDEO_TYPES = ['mp4', 'webm'];
const extOf = (name: string) => (name.split('.').pop() || '').toLowerCase();
const isVideoFile = (file: File) => VIDEO_TYPES.includes(extOf(file.name)) || file.type.startsWith('video/');
function fileProblem(file: File): string | null {
  const ext = extOf(file.name);
  if (file.type.startsWith('video/') || ['mov', 'mkv', 'avi', 'm4v'].includes(ext)) {
    if (!VIDEO_TYPES.includes(ext)) return 'Videos must be MP4 or WebM.';
    return file.size > 1024 * 1024 * 1024 ? 'Videos can be up to 1 GB.' : null;
  }
  if (!DOC_TYPES.includes(ext)) return 'Use PDF, Word, PowerPoint, text, audio, or an MP4/WebM video.';
  return file.size > 50 * 1024 * 1024 ? 'Files can be up to 50 MB.' : null;
}
// Plain words for whether the tutor can read a saved file yet.
const FILE_STATE_LABEL: Record<string, { text: string; tone: 'ok' | 'wait' | 'bad' }> = {
  ready: { text: 'Tutor can use it', tone: 'ok' },
  reading: { text: 'Reading…', tone: 'wait' },
  not_read: { text: 'Not read yet', tone: 'wait' },
  no_text: { text: 'No text found (scanned?)', tone: 'bad' },
  unsupported: { text: "Can't be read", tone: 'bad' },
  failed: { text: "Couldn't read it", tone: 'bad' },
  blocked: { text: 'Needs confirmation', tone: 'bad' },
};

const errorMessage = (err: unknown) => (err instanceof Error && err.message ? err.message : 'Unexpected error');

function generateCourseAutoTags(course: { name: string; courseName?: string; type?: string; level?: string; summary?: string; description?: string }): string[] {
  const text = `${course.name} ${course.courseName||''} ${course.type||''} ${course.level||''} ${course.summary||''} ${course.description||''}`.toLowerCase();
  const tags = new Set<string>();
  if (/math|algebra|calculus|geometry|trigonometry|statistic/.test(text)) { tags.add('#Mathematics'); tags.add('#STEM'); }
  if (/physic|mechanic|thermodynamic|quantum|kinematic/.test(text)) { tags.add('#Physics'); tags.add('#STEM'); }
  if (/chem|molecule|reaction|organic|element/.test(text)) { tags.add('#Chemistry'); tags.add('#STEM'); }
  if (/bio|genetics|cell|organism|ecosystem/.test(text)) { tags.add('#Biology'); tags.add('#LifeSciences'); }
  if (/english|literature|writing|essay|grammar|language/.test(text)) { tags.add('#LanguageArts'); tags.add('#Humanities'); }
  if (/computer|code|python|java|algorithm|data|software|ai|tech/.test(text)) { tags.add('#ComputerScience'); tags.add('#Tech&AI'); }
  if (/grade 10|year 11|secondary|high school/.test(text)) tags.add('#SecondaryEducation');
  if (/advanced|ap|honors|higher/.test(text)) tags.add('#AdvancedLevel');
  if (/national/.test(text)) tags.add('#NationalCurriculum');
  if (/igcse|cambridge/.test(text)) tags.add('#IGCSE');
  if (/ib|baccalaureate/.test(text)) tags.add('#IBProgram');
  if (tags.size === 0) { tags.add('#GeneralCurriculum'); tags.add('#InstitutionalLearning'); }
  tags.add('#AI-Indexed'); tags.add('#SocraticTutor'); tags.add('#ActiveLearning');
  return Array.from(tags);
}

export const CurriculumCenter: React.FC<{ isEnaraAdmin?: boolean }> = () => {
  const spark = useUiDesign() === 'spark';
  const [activeTab, setActiveTab] = useState<'curriculums' | 'batches' | 'instances'>('curriculums');
  const [curriculums, setCurriculums] = useState<Curriculum[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [courseInstances, setCourseInstances] = useState<CourseInstanceRow[]>([]);
  // Multi-class step 6: archiving, only when the backend switch is on.
  const [archiveSettings, setArchiveSettings] = useState<ArchiveSettings>({ groupArchive: false, studentArchive: false });
  const [archiveRefresh, setArchiveRefresh] = useState(0);
  useEffect(() => { fetchArchiveSettings().then(setArchiveSettings); }, []);
  const [students, setStudents] = useState<Student[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Batches, class instances and the student list are school-admin data;
  // teachers work with their own curricula and publish them to their classes.
  const schoolAdmin = staffPageAllowed(getSessionUser()?.role, 'students');
  // Simple flow, one window in 3 steps: 1 Details, 2 Lessons and files, 3 Classes.
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3>(1);
  const [rightsAttested, setRightsAttested] = useState(false);
  const [classOptions, setClassOptions] = useState<CurriculumClassRow[] | null>(null);
  const [pickedClasses, setPickedClasses] = useState<string[]>([]);
  const [publishing, setPublishing] = useState(false);
  const [fileStates, setFileStates] = useState<Record<string, CurriculumFileRow>>({});
  // Class teachers (school admins pick them on the class card).
  const [staff, setStaff] = useState<WorkspaceUser[]>([]);
  const [teacherTarget, setTeacherTarget] = useState<CourseInstanceRow | null>(null);
  const [pickedTeachers, setPickedTeachers] = useState<string[]>([]);

  const loadClassOptions = async (id: string) => {
    setClassOptions(null);
    try {
      const { classes } = await fetchCurriculumClasses(id);
      setClassOptions(classes);
      setPickedClasses(classes.filter((c) => c.linked).map((c) => c.id));
    } catch (err) {
      setClassOptions([]);
      toast.error('Could not load your classes', errorMessage(err));
    }
  };
  const loadFileStates = async (id: string) => {
    try {
      const { files } = await fetchCurriculumFiles(id);
      setFileStates(Object.fromEntries(files.map((f) => [f.upload, f])));
    } catch {
      setFileStates({});
    }
  };

  const loadAll = async () => {
    setIsLoading(true);
    setLoadError(null);
    const none = Promise.resolve([] as never[]);
    const [c, b, i, s] = await Promise.allSettled([
      fetchCurriculums(),
      schoolAdmin ? fetchBatches() : none,
      schoolAdmin ? fetchCourseInstances() : none,
      schoolAdmin ? fetchStudents() : none,
    ]);
    if (schoolAdmin) fetchWorkspaceUsers().then((r) => setStaff(r.users.filter((u) => u.role === 'teacher' && u.status === 'active'))).catch(() => setStaff([]));
    if (c.status === 'fulfilled') setCurriculums(c.value as Curriculum[]);
    if (b.status === 'fulfilled') setBatches(b.value as Batch[]);
    if (i.status === 'fulfilled') setCourseInstances(i.value as CourseInstanceRow[]);
    if (s.status === 'fulfilled') setStudents(s.value as Student[]);
    const failed = [c, b, i, s].find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) {
      const message = errorMessage(failed.reason);
      setLoadError(message);
      toast.error('Could not load curriculum data', message);
    }
    setIsLoading(false);
  };

  useEffect(() => {
    loadAll();
  }, []);

  // Search & Filter States
  const [curriculumSearch, setCurriculumSearch] = useState('');
  const [curriculumTypeFilter, setCurriculumTypeFilter] = useState('All Types');
  const [curriculumStatusFilter, setCurriculumStatusFilter] = useState('All Status');
  const [batchSearch, setBatchSearch] = useState('');
  const [batchFilter, setBatchFilter] = useState<'all' | 'assigned' | 'unassigned'>('all');
  
  const [instanceSearch, setInstanceSearch] = useState('');
  const [instanceYearFilter, setInstanceYearFilter] = useState('All Years');
  const [instanceBatchFilter, setInstanceBatchFilter] = useState('All Batches');

  // Modal States
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [showBatchModal, setShowBatchModal] = useState(false);
  const [showInstanceModal, setShowInstanceModal] = useState(false);
  const [showAssignStudentModal, setShowAssignStudentModal] = useState(false);
  const [selectedInstance, setSelectedInstance] = useState<CourseInstanceRow | null>(null);
  const [editingBatch, setEditingBatch] = useState<Batch | null>(null);
  const [editingCurriculum, setEditingCurriculum] = useState<Curriculum | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [videoProgress, setVideoProgress] = useState<string | null>(null);

  // Form States for Batch
  const emptyBatchForm = { name: '', studentCount: 0, academicYear: '2023-2024', groupId: '' };
  const [batchForm, setBatchForm] = useState(emptyBatchForm);

  // Form States for Instance
  const emptyInstanceForm = {
    courseId: '',
    courseName: '',
    academicYear: '2023-2024',
    batchId: '',
    curriculumId: '',
    groupId: '',
    visibility: 'student' as CourseVisibility,
  };
  const [instanceForm, setInstanceForm] = useState(emptyInstanceForm);

  // Form States for Curriculum
  const [curriculumForm, setCurriculumForm] = useState({
    name: '',
    courseName: '',
    type: 'National',
    level: 'Grade 10',
    languages: ['English'],
    summary: '',
    description: ''
  });
  const [chapters, setChapters] = useState<Chapter[]>([]);
  // Files picked in the form; uploaded once the curriculum exists on the backend.
  const [pendingFiles, setPendingFiles] = useState<Record<string, File[]>>({});
  const [expandedChapters, setExpandedChapters] = useState<string[]>([]);
  // Each chapter's quiz as last saved, to save only the quizzes that changed.
  const savedQuizzes = React.useRef<Record<string, string>>({});
  const rememberQuizzes = (list: Chapter[]) => {
    savedQuizzes.current = Object.fromEntries(list.map(ch => [ch.id, quizFingerprint(ch.quiz?.questions)]));
  };

  // Saves the quizzes edited in the form (snapshot taken before saving) that differ from the saved ones.
  const saveChangedQuizzes = async (curriculum: Curriculum, edited: Chapter[]): Promise<Curriculum> => {
    let latest = curriculum;
    for (const ch of edited) {
      if (!latest.chapters.some(c => c.id === ch.id)) continue;
      if (quizFingerprint(ch.quiz?.questions) === (savedQuizzes.current[ch.id] ?? quizFingerprint(undefined))) continue;
      latest = (await setChapterQuiz(latest.id, ch.id, normalizeQuiz(ch.quiz?.questions))) as Curriculum;
    }
    rememberQuizzes(latest.chapters);
    setChapters(latest.chapters.map(c => ({ ...c, uploads: c.uploads || [] })));
    return latest;
  };

  const filteredCurriculums = useMemo(() => {
    return curriculums.filter(c => {
      if (!c) return false;
      const searchLower = curriculumSearch.toLowerCase();
      const matchesSearch = 
        (c.name && c.name.toLowerCase().includes(searchLower)) ||
        (c.id && c.id.toLowerCase().includes(searchLower)) ||
        (c.courseName && c.courseName.toLowerCase().includes(searchLower)) ||
        (c.type && c.type.toLowerCase().includes(searchLower));
      
      const matchesType = curriculumTypeFilter === 'All Types' || c.type === curriculumTypeFilter;
      const matchesStatus = curriculumStatusFilter === 'All Status' || (c.status && c.status === curriculumStatusFilter.toLowerCase());
      
      return matchesSearch && matchesType && matchesStatus;
    });
  }, [curriculums, curriculumSearch, curriculumTypeFilter, curriculumStatusFilter]);

  const filteredBatches = useMemo(() => {
    return batches.filter(b => {
      const matchesSearch = b.name.toLowerCase().includes(batchSearch.toLowerCase());
      const matchesFilter = 
        batchFilter === 'all' ? true :
        batchFilter === 'assigned' ? !!b.curriculumId :
        !b.curriculumId;
      return matchesSearch && matchesFilter;
    });
  }, [batches, batchSearch, batchFilter]);

  const filteredInstances = useMemo(() => {
    return courseInstances.filter(inst => {
      const matchesSearch = inst.courseName.toLowerCase().includes(instanceSearch.toLowerCase()) ||
                           inst.courseId.toLowerCase().includes(instanceSearch.toLowerCase());
      const matchesYear = instanceYearFilter === 'All Years' || inst.academicYear === instanceYearFilter;
      const matchesBatch = instanceBatchFilter === 'All Batches' || inst.batchId === instanceBatchFilter;
      
      return matchesSearch && matchesYear && matchesBatch;
    });
  }, [courseInstances, instanceSearch, instanceYearFilter, instanceBatchFilter]);

  const replaceCurriculum = (updated: Curriculum) =>
    setCurriculums(prev => prev.map(c => (c.id === updated.id ? updated : c)));
  const replaceBatch = (updated: Batch) =>
    setBatches(prev => prev.map(b => (b.id === updated.id ? updated : b)));
  const replaceInstance = (updated: CourseInstanceRow) => {
    setCourseInstances(prev => prev.map(i => (i.id === updated.id ? updated : i)));
    setSelectedInstance(prev => (prev && prev.id === updated.id ? updated : prev));
  };

  // Uploads the files picked for each chapter; returns the curriculum as the backend now has it,
  // and how many files failed (those stay in the list so the user can retry or remove them).
  const uploadPendingFiles = async (curriculum: Curriculum): Promise<{ latest: Curriculum; failed: number }> => {
    let latest = curriculum;
    let failed = 0;
    for (const [chapterId, files] of Object.entries(pendingFiles)) {
      if (!latest.chapters.some(ch => ch.id === chapterId)) continue;
      for (const file of files) {
        try {
          const isVideo = /\.(mp4|webm|mov|mkv|avi|m4v)$/i.test(file.name) || file.type.startsWith('video/');
          let res: any;
          if (isVideo) {
            setVideoProgress(`${file.name}: preparing…`);
            res = await uploadChapterVideo(latest.id, chapterId, file, (stage, f) =>
              setVideoProgress(`${file.name}: ${stage === 'compressing' ? 'compressing' : 'uploading'} ${Math.round(f * 100)}%`),
            );
            const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
            toast.success(
              'Video uploaded',
              res.compressed ? `${file.name} compressed from ${mb(res.originalBytes)} to ${mb(res.finalBytes)}.` : `${file.name} (${mb(res.finalBytes)}).`,
            );
          } else {
            res = await uploadChapterFile(latest.id, chapterId, file, rightsAttested);
          }
          if (res?.curriculum) latest = res.curriculum;
          setPendingFiles(prev => ({ ...prev, [chapterId]: (prev[chapterId] || []).filter(f => f !== file) }));
        } catch (err) {
          failed += 1;
          toast.error(`Upload failed: ${file.name}`, errorMessage(err));
        } finally {
          setVideoProgress(null);
        }
      }
    }
    // Keep the form in step with the backend so a retry doesn't drop or repeat uploads.
    setChapters(latest.chapters.map(ch => ({ ...ch, uploads: ch.uploads || [] })));
    return { latest, failed };
  };

  // Saves the form (creating the curriculum the first time), uploads the picked files and
  // saves changed quizzes. Returns null when something failed, so the window stays open.
  const saveCurriculum = async (): Promise<Curriculum | null> => {
    // Check every lesson quiz first, so nothing is half saved.
    const edited = chapters;
    const quizIssue = edited.map(ch => ({ ch, problems: quizProblems(ch.quiz?.questions || []) })).find(x => x.problems.length);
    if (quizIssue) {
      toast.error('Check the lesson quiz', `${quizIssue.ch.title || 'A lesson'}: ${quizIssue.problems[0]}`);
      setExpandedChapters(prev => (prev.includes(quizIssue.ch.id) ? prev : [...prev, quizIssue.ch.id]));
      return null;
    }
    if (pendingDocuments && !rightsAttested) {
      toast.error('Confirm the files first', 'Tick "I have the right to upload these files" under the lessons.');
      return null;
    }
    setIsSaving(true);
    const payload = {
      name: curriculumForm.name,
      courseName: curriculumForm.courseName || curriculumForm.name,
      type: curriculumForm.type,
      level: curriculumForm.level,
      languages: curriculumForm.languages,
      summary: curriculumForm.summary,
      description: curriculumForm.description,
      chapters: chapters.map(ch => ({
        id: ch.id,
        title: ch.title,
        uploads: ch.uploads,
        description: ch.description || '',
      })),
    };

    try {
      let saved: Curriculum;
      if (editingCurriculum) {
        // Only what changed since the window opened, with the revision it started from.
        const changes = curriculumChanges(editingCurriculum, payload);
        saved = changes ? ((await updateCurriculum(editingCurriculum.id, changes)) as Curriculum) : editingCurriculum;
      } else {
        saved = (await createCurriculum({ ...payload, status: 'draft' })) as Curriculum;
        // Insert right away so a failed upload below doesn't hide the new record;
        // a retry from the still-open window then updates it instead of creating a duplicate.
        setCurriculums(prev => [saved, ...prev]);
      }
      setEditingCurriculum(saved);
      const uploaded = await uploadPendingFiles(saved);
      saved = await saveChangedQuizzes(uploaded.latest, edited);
      replaceCurriculum(saved);
      setEditingCurriculum(saved);
      void loadFileStates(saved.id);
      if (uploaded.failed) {
        toast.error('Some files did not upload', 'They are still in the list. Try again, or remove them.');
        return null;
      }
      return saved;
    } catch (err) {
      if (err instanceof ApiError && err.code === 'CURRICULUM_CHANGED') {
        toast.error('Someone else saved this curriculum', 'Your changes were not saved. Close it, open it again to see their changes, then redo yours.');
      } else {
        toast.error('Could not save curriculum', errorMessage(err));
      }
      return null;
    } finally {
      setIsSaving(false);
    }
  };

  const closeCurriculumWindow = () => {
    setShowUploadModal(false);
    resetCurriculumForm();
  };

  // Step 2: "Save draft" closes the window; "Next" saves and opens the class list.
  const saveDraftAndClose = async () => {
    const saved = await saveCurriculum();
    if (!saved) return;
    toast.success('Draft saved', saved.name);
    closeCurriculumWindow();
  };
  const saveAndChooseClasses = async () => {
    const saved = await saveCurriculum();
    if (!saved) return;
    setWizardStep(3);
    void loadClassOptions(saved.id);
  };

  // Step 3: publish to exactly the ticked classes (a draft is published on the way).
  const publishToPickedClasses = async () => {
    if (!editingCurriculum) return;
    setPublishing(true);
    try {
      const res = await setCurriculumClasses(editingCurriculum.id, pickedClasses);
      replaceCurriculum(res.curriculum as Curriculum);
      const n = res.classes.filter((c) => c.linked).length;
      toast.success(n ? `Published to ${n} ${n === 1 ? 'class' : 'classes'}` : 'Taken off all classes', res.curriculum?.name);
      if (schoolAdmin) fetchCourseInstances().then((rows) => setCourseInstances(rows as CourseInstanceRow[])).catch(() => undefined);
      closeCurriculumWindow();
    } catch (err) {
      toast.error('Could not publish', errorMessage(err));
    } finally {
      setPublishing(false);
    }
  };

  const resetCurriculumForm = () => {
    setCurriculumForm({
      name: '',
      courseName: '',
      type: 'National',
      level: 'Grade 10',
      languages: ['English'],
      summary: '',
      description: ''
    });
    setChapters([]);
    savedQuizzes.current = {};
    setPendingFiles({});
    setExpandedChapters([]);
    setEditingCurriculum(null);
    setWizardStep(1);
    setRightsAttested(false);
    setClassOptions(null);
    setPickedClasses([]);
    setFileStates({});
  };

  const openEditCurriculum = (curr: Curriculum) => {
    setEditingCurriculum(curr);
    setCurriculumForm({
      name: curr.name || '',
      courseName: curr.courseName || '',
      type: curr.type || 'National',
      level: curr.level || '',
      languages: curr.languages?.length ? curr.languages : ['English'],
      summary: curr.summary || '',
      description: curr.description || ''
    });
    setChapters((curr.chapters || []).map(ch => ({ ...ch, uploads: ch.uploads || [] })));
    rememberQuizzes(curr.chapters || []);
    setPendingFiles({});
    setExpandedChapters([]);
    setWizardStep(1);
    setRightsAttested(false);
    setClassOptions(null);
    void loadFileStates(curr.id);
    setShowUploadModal(true);
  };

  // "Publish to classes" on a card: the same window, straight at step 3.
  const openPublish = (curr: Curriculum) => {
    openEditCurriculum(curr);
    setWizardStep(3);
    void loadClassOptions(curr.id);
  };

  const addChapter = () => {
    const newChapter: Chapter = {
      id: `ch${Date.now()}`,
      title: '',
      uploads: [],
      description: ''
    };
    setChapters(prev => [...prev, newChapter]);
    setExpandedChapters(prev => [...prev, newChapter.id]);
  };

  const updateChapter = (id: string, updates: Partial<Chapter>) => {
    setChapters(prev => prev.map(ch => ch.id === id ? { ...ch, ...updates } : ch));
  };

  const removeChapter = (id: string) => {
    setChapters(prev => prev.filter(ch => ch.id !== id));
    setPendingFiles(prev => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const toggleChapter = (id: string) => {
    setExpandedChapters(prev => 
      prev.includes(id) ? prev.filter(i => i !== id) : [...prev, id]
    );
  };

  // The same types and sizes the server accepts, checked before anything is sent.
  const handleFileUpload = (chapterId: string, file: File) => {
    const problem = fileProblem(file);
    if (problem) {
      toast.error(`Can't add ${file.name}`, problem);
      return;
    }
    setPendingFiles(prev => ({ ...prev, [chapterId]: [...(prev[chapterId] || []), file] }));
  };
  const pendingDocuments = Object.values(pendingFiles).some(files => files.some(f => !isVideoFile(f)));

  const removeUpload = (chapterId: string, fileName: string) => {
    setChapters(prev => prev.map(ch => 
      ch.id === chapterId ? { ...ch, uploads: ch.uploads.filter(u => u !== fileName) } : ch
    ));
  };

  const removePendingFile = (chapterId: string, file: File) => {
    setPendingFiles(prev => ({ ...prev, [chapterId]: (prev[chapterId] || []).filter(f => f !== file) }));
  };

  const handleDeleteCurriculum = async (curr: Curriculum) => {
    if (!window.confirm(`Delete "${curr.name}"? Its classes stop showing it to students, and the tutor stops using its files.`)) return;
    try {
      await deleteCurriculum(curr.id);
      setCurriculums(prev => prev.filter(c => c.id !== curr.id));
      setBatches(prev => prev.map(b => (b.curriculumId === curr.id ? { ...b, curriculumId: undefined } : b)));
      setCourseInstances(prev => prev.map(i => (i.curriculumId === curr.id ? { ...i, curriculumId: undefined } : i)));
      toast.success('Curriculum deleted', curr.name);
    } catch (err) {
      toast.error('Could not delete curriculum', errorMessage(err));
    }
  };


  const handleSaveBatch = async () => {
    setIsSaving(true);
    const data = {
      name: batchForm.name,
      studentCount: batchForm.studentCount,
      academicYear: batchForm.academicYear,
      groupId: batchForm.groupId || undefined,
    };
    try {
      if (editingBatch) {
        const updated = (await updateBatch(editingBatch.id, data)) as Batch;
        replaceBatch(updated);
        // The backend renames the batch in its curriculum's assignedBatches too.
        if (editingBatch.name !== updated.name) {
          setCurriculums(prev => prev.map(c => ({
            ...c,
            assignedBatches: c.assignedBatches.map(name => name === editingBatch.name ? updated.name : name)
          })));
        }
      } else {
        const created = (await createBatch(data)) as Batch;
        setBatches(prev => [...prev, created]);
      }
      setShowBatchModal(false);
      setEditingBatch(null);
      setBatchForm(emptyBatchForm);
    } catch (err) {
      toast.error('Could not save batch', errorMessage(err));
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveInstance = async () => {
    setIsSaving(true);
    try {
      const created = (await createCourseInstance({
        courseId: instanceForm.courseId.trim(),
        courseName: instanceForm.courseName,
        academicYear: instanceForm.academicYear,
        batchId: instanceForm.batchId,
        curriculumId: instanceForm.curriculumId || undefined,
        groupId: instanceForm.groupId || undefined,
        visibility: instanceForm.visibility,
      })) as CourseInstanceRow;
      setCourseInstances(prev => [created, ...prev]);
      setShowInstanceModal(false);
      setInstanceForm(emptyInstanceForm);
    } catch (err) {
      toast.error('Could not create course instance', errorMessage(err));
    } finally {
      setIsSaving(false);
    }
  };

  // Class teachers: a teacher publishes curricula only to the classes they teach.
  const openTeacherPicker = (inst: CourseInstanceRow) => {
    setTeacherTarget(inst);
    setPickedTeachers(inst.instructorIds || []);
  };
  const saveClassTeachers = async () => {
    if (!teacherTarget) return;
    setIsSaving(true);
    try {
      const updated = (await updateCourseInstance(teacherTarget.id, { instructorIds: pickedTeachers })) as CourseInstanceRow;
      replaceInstance(updated);
      toast.success('Class teachers saved', teacherTarget.courseName);
      setTeacherTarget(null);
    } catch (err) {
      toast.error('Could not save class teachers', errorMessage(err));
    } finally {
      setIsSaving(false);
    }
  };
  const teacherNames = (inst: CourseInstanceRow) =>
    (inst.instructorIds || []).map((id) => staff.find((u) => u.id === id)).filter(Boolean).map((u) => u!.name || u!.email);

  const handleVisibilityChange = async (inst: CourseInstanceRow, visibility: CourseVisibility) => {
    try {
      replaceInstance((await updateCourseInstance(inst.id, { visibility })) as CourseInstanceRow);
    } catch (err) {
      toast.error('Could not update visibility', errorMessage(err));
    }
  };

  const handleDeleteInstance = async (inst: CourseInstanceRow) => {
    if (!window.confirm(`Delete course instance "${inst.courseName}"?`)) return;
    try {
      await deleteCourseInstance(inst.id);
      setCourseInstances(prev => prev.filter(i => i.id !== inst.id));
    } catch (err) {
      // Step 6: a class that still has students can't be deleted; offer to archive it.
      if (isHasStudentsError(err)) {
        if (window.confirm(`"${inst.courseName}" still has active students. ${errorMessage(err)}\n\nArchive the class instead? Its history, grades and reports are kept.`)) await handleArchiveInstance(inst, true);
        return;
      }
      toast.error('Could not delete course instance', errorMessage(err));
    }
  };

  const handleArchiveInstance = async (inst: CourseInstanceRow, confirmed = false) => {
    if (!confirmed && !window.confirm(`Archive "${inst.courseName}"? It is closed and hidden from students; its history, grades and reports are kept, and it can be restored.`)) return;
    try {
      const r = await archiveCourseInstance(inst.id);
      setCourseInstances(prev => prev.filter(i => i.id !== inst.id));
      setArchiveRefresh(k => k + 1);
      toast.success('Class archived', `${inst.courseName} was archived (${r?.explicitMembers ?? 0} student${r?.explicitMembers === 1 ? '' : 's'} taken off its list).`);
    } catch (err) {
      toast.error('Could not archive the class', errorMessage(err));
    }
  };

  const [uploadingInstanceId, setUploadingInstanceId] = useState<string | null>(null);

  // Sends a course file to the AI engine for ingestion.
  const handleInstanceFileUpload = async (inst: CourseInstanceRow, file: File) => {
    const problem = courseFileProblem(file);
    if (problem) {
      toast.error(`Can't upload ${file.name}`, problem);
      return;
    }
    setUploadingInstanceId(inst.id);
    try {
      await uploadCourseFile(inst.id, file);
      toast.success('File sent for processing', `${file.name} was uploaded to ${inst.courseName}.`);
    } catch (err) {
      toast.error(`Upload failed: ${file.name}`, errorMessage(err));
    } finally {
      setUploadingInstanceId(null);
    }
  };

  const handleAssignStudent = async (studentId: string) => {
    if (!selectedInstance) return;
    try {
      replaceInstance((await assignStudentToCourseInstance(selectedInstance.id, studentId)) as CourseInstanceRow);
      setShowAssignStudentModal(false);
    } catch (err) {
      toast.error('Could not assign student', errorMessage(err));
    }
  };

  const removeStudentFromInstance = async (instanceId: string, studentId: string) => {
    try {
      replaceInstance((await removeStudentFromCourseInstance(instanceId, studentId)) as CourseInstanceRow);
    } catch (err) {
      toast.error('Could not remove student', errorMessage(err));
    }
  };

  // Multi-class: a student added to this class outside its own list leaves
  // through their extra class membership (the row is kept as history).
  const removeExtraStudentFromInstance = async (inst: CourseInstanceRow, studentId: string) => {
    try {
      await removeStudentMembership(studentId, 'class', inst.id);
      replaceInstance({ ...inst, extraStudentIds: (inst.extraStudentIds ?? []).filter(id => id !== studentId) });
    } catch (err) {
      toast.error('Could not remove student', errorMessage(err));
    }
  };

  const handleDeleteBatch = async (id: string) => {
    const batch = batches.find(b => b.id === id);
    if (!batch) return;
    if (!window.confirm(`Delete batch "${batch.name}"?`)) return;

    try {
      await deleteBatch(id);
      setBatches(prev => prev.filter(b => b.id !== id));
      // The backend also removes it from its curriculum's assigned list.
      setCurriculums(prev => prev.map(c => ({
        ...c,
        assignedBatches: c.assignedBatches.filter(name => name !== batch.name)
      })));
    } catch (err) {
      // Step 6: a group that still has students can't be deleted; offer to archive it.
      if (isHasStudentsError(err)) {
        if (window.confirm(`"${batch.name}" still has active students. ${errorMessage(err)}\n\nArchive the group instead? Its students will be listed under "Students without an active group" so you can place them, and its history is kept.`)) await handleArchiveBatch(batch, true);
        return;
      }
      toast.error('Could not delete batch', errorMessage(err));
    }
  };

  const handleArchiveBatch = async (batch: Batch, confirmed = false) => {
    if (!confirmed && !window.confirm(`Archive "${batch.name}"? It is closed; its students will be listed under "Students without an active group". Its history, grades and reports are kept, and it can be restored.`)) return;
    try {
      const r = await archiveBatch(batch.id);
      setBatches(prev => prev.filter(b => b.id !== batch.id));
      setArchiveRefresh(k => k + 1);
      toast.success('Group archived', `${batch.name} was archived. ${r?.studentsUnplaced ?? 0} student${r?.studentsUnplaced === 1 ? '' : 's'} now need${r?.studentsUnplaced === 1 ? 's' : ''} a group.`);
    } catch (err) {
      toast.error('Could not archive the group', errorMessage(err));
    }
  };

  const openBatchModal = (batch?: Batch) => {
    if (batch) {
      setEditingBatch(batch);
      setBatchForm({
        name: batch.name,
        studentCount: batch.studentCount || 0,
        academicYear: batch.academicYear || '2023-2024',
        groupId: batch.groupId || ''
      });
    } else {
      setEditingBatch(null);
      setBatchForm(emptyBatchForm);
    }
    setShowBatchModal(true);
  };

  const handleOpenMaterial = (file: File) => {
    const url = URL.createObjectURL(file);
    window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const uploadLabel = (path: string) => path.split('?')[0].split('/').pop()?.replace(/^[0-9a-f-]{36}-/i, '') || path;

  const listStatus = (isEmpty: boolean, emptyText: string) => {
    if (isLoading) {
      return <div className="col-span-full py-16 text-center text-sm text-slate-500">Loading...</div>;
    }
    if (loadError && isEmpty) {
      return (
        <div className="col-span-full py-16 text-center text-sm text-slate-500">
          Could not load data: {loadError}{' '}
          <button onClick={loadAll} className="text-teal-600 font-bold hover:underline">Retry</button>
        </div>
      );
    }
    if (isEmpty) {
      return <div className="col-span-full py-16 text-center text-sm text-slate-500">{emptyText}</div>;
    }
    return null;
  };

  return (
    <div className={spark ? 'sp-page p-4 sm:p-8 sp-stack relative' : "max-w-7xl mx-auto px-4 sm:px-8 py-8 animate-slide-in relative"}>
      <div className={spark ? 'sp-ph' : "flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6"}>
        <div className="flex items-start gap-3">
          <div>
            <p className={spark ? 'eyebrow' : "text-xs font-bold uppercase tracking-wide text-teal-700"}>{schoolAdmin ? 'School admin' : 'Teaching'}</p>
            <h1 className={spark ? undefined : "text-3xl font-extrabold text-slate-900 mt-1"}>Curriculum Center</h1>
            <p className={spark ? undefined : "text-slate-600 mt-1"}>Create a curriculum, add lesson files, and publish it to your classes.</p>
          </div>
        </div>
        <div className={spark ? 'act' : "flex gap-3"}>
          {activeTab === 'curriculums' ? (
            <button 
              onClick={() => setShowUploadModal(true)}
              className={spark ? 'sp-btn primary' : "flex-1 sm:flex-none bg-teal-600 hover:bg-teal-700 text-white px-4 sm:px-5 h-11 rounded-md font-semibold flex items-center justify-center gap-2 transition-all text-sm"}
            >
              <Plus size={20} />
              New curriculum
            </button>
          ) : activeTab === 'batches' ? (
            <button 
              onClick={() => openBatchModal()}
              className={spark ? 'sp-btn primary' : "flex-1 sm:flex-none bg-teal-600 hover:bg-teal-700 text-white px-4 sm:px-5 h-11 rounded-md font-semibold flex items-center justify-center gap-2 transition-all text-sm"}
            >
              <Plus size={20} />
              New Batch
            </button>
          ) : (
            <button 
              onClick={() => setShowInstanceModal(true)}
              className={spark ? 'sp-btn primary' : "flex-1 sm:flex-none bg-teal-600 hover:bg-teal-700 text-white px-4 sm:px-5 h-11 rounded-md font-semibold flex items-center justify-center gap-2 transition-all text-sm"}
            >
              <Plus size={20} />
              New Instance
            </button>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div hidden={spark && !schoolAdmin} className={spark ? 'sp-tabs' : "flex gap-6 sm:gap-8 border-b border-slate-200 mb-8 overflow-x-auto no-scrollbar"} role={spark ? 'tablist' : undefined}>
        <button 
          onClick={() => setActiveTab('curriculums')}
          role={spark ? 'tab' : undefined} aria-selected={spark ? activeTab === 'curriculums' : undefined}
          className={`pb-4 text-sm font-bold transition-all relative whitespace-nowrap ${
            activeTab === 'curriculums' ? 'text-teal-700' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Curriculums
          {!spark && activeTab === 'curriculums' && <div className="absolute bottom-0 left-0 w-full h-0.5 bg-teal-600 rounded-full" />}
        </button>
        {schoolAdmin && (<>
        <button 
          onClick={() => setActiveTab('batches')}
          role={spark ? 'tab' : undefined} aria-selected={spark ? activeTab === 'batches' : undefined}
          className={`pb-4 text-sm font-bold transition-all relative whitespace-nowrap ${
            activeTab === 'batches' ? 'text-teal-700' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Batches
          {!spark && activeTab === 'batches' && <div className="absolute bottom-0 left-0 w-full h-0.5 bg-teal-600 rounded-full" />}
        </button>
        <button 
          onClick={() => setActiveTab('instances')}
          role={spark ? 'tab' : undefined} aria-selected={spark ? activeTab === 'instances' : undefined}
          className={`pb-4 text-sm font-bold transition-all relative whitespace-nowrap ${
            activeTab === 'instances' ? 'text-teal-700' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Course Instances
          {!spark && activeTab === 'instances' && <div className="absolute bottom-0 left-0 w-full h-0.5 bg-teal-600 rounded-full" />}
        </button>
        </>)}
      </div>

      {activeTab === 'curriculums' ? (
        <>
          {/* Filters */}
          <div className="flex flex-col lg:flex-row gap-4 mb-8">
            <div className="relative flex-1">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={20} />
              <input 
                type="text" 
                value={curriculumSearch}
                onChange={(e) => setCurriculumSearch(e.target.value)}
                placeholder="Search curriculums by name, ID, or type..." 
                className="w-full pl-12 pr-4 h-11 bg-white border border-slate-300 rounded-md text-sm focus:ring-2 focus:ring-teal-500/10 transition-all outline-none"
              />
            </div>
            <div className="flex flex-wrap gap-3">
              <div className="relative">
                <Filter className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
                <select 
                  value={curriculumTypeFilter}
                  onChange={(e) => setCurriculumTypeFilter(e.target.value)}
                  className="appearance-none pl-10 pr-10 h-11 bg-white border border-slate-300 rounded-md text-sm font-medium text-slate-700 outline-none focus:ring-2 focus:ring-teal-500/10 transition-all cursor-pointer"
                >
                  <option>All Types</option>
                  <option>National</option>
                  <option>IGCSE</option>
                  <option>IB</option>
                  <option>American</option>
                </select>
                <ChevronDown size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              </div>
              <div className="relative">
                <Clock className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
                <select 
                  value={curriculumStatusFilter}
                  onChange={(e) => setCurriculumStatusFilter(e.target.value)}
                  className="appearance-none pl-10 pr-10 h-11 bg-white border border-slate-300 rounded-md text-sm font-medium text-slate-700 outline-none focus:ring-2 focus:ring-teal-500/10 transition-all cursor-pointer"
                >
                  <option>All Status</option>
                  <option>Draft</option>
                  <option>Deployed</option>
                </select>
                <ChevronDown size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {listStatus(filteredCurriculums.length === 0, curriculums.length === 0 ? 'No curriculums yet. Click "New curriculum" to create one.' : 'No curriculums match your filters.')}
            {!isLoading && filteredCurriculums.map((curr) => (
              <div key={curr.id} className="bg-white border border-slate-200 rounded-xl p-6 hover:border-teal-200 transition-all group relative overflow-hidden flex flex-col">
                {/* Status Badge */}
                <div className="absolute top-0 right-0">
                  <div className={`px-6 py-2 rounded-bl-2xl text-xs font-bold   ${
                    curr.status === 'deployed' ? 'bg-emerald-500 text-white' : 'bg-amber-400 text-white'
                  }`}>
                    {curr.status === 'deployed' ? 'Published' : 'Draft'}
                  </div>
                </div>

                <div className="mb-6">
                  <div className="flex items-center gap-3 mb-3">
                    <span className="px-2 py-1 bg-slate-100 text-slate-500 text-xs font-mono font-bold rounded">
                      {curr.id}
                    </span>
                    <span className="px-2 py-1 bg-teal-50 text-teal-600 text-xs font-bold rounded">
                      {curr.type}
                    </span>
                  </div>
                  <h3 className="text-xl font-bold text-slate-900 mb-2 group-hover:text-teal-600 transition-colors">{curr.name}</h3>
                  <p className="text-sm text-slate-500 line-clamp-2">{curr.summary}</p>
                </div>

                <div className="grid grid-cols-2 gap-4 mb-4">
                  <div className="p-3 bg-slate-50 rounded-xl">
                    <p className="text-xs font-bold text-slate-500 mb-1">Lessons</p>
                    <p className="text-lg font-bold text-slate-900">{curr.subjectsCount}</p>
                  </div>
                  <div className="p-3 bg-slate-50 rounded-xl">
                    <p className="text-xs font-bold text-slate-500 mb-1">Groups</p>
                    <p className="text-lg font-bold text-slate-900">{curr.assignedBatches.length}</p>
                  </div>
                </div>

                {/* Automatic Course Tags */}
                <div className="mb-6 p-3 bg-slate-50/80 rounded-xl border border-slate-100/80 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-500 flex items-center gap-1">
                      <Tag size={10} className="text-teal-600" /> Automatic Tags
                    </span>
                    <span className="text-xs font-bold text-teal-600 bg-teal-50 px-1.5 py-0.5 rounded border border-teal-200/60 flex items-center gap-0.5">
                      <Sparkles size={8} /> Auto-Tagged
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {(curr.tags && curr.tags.length > 0 ? curr.tags : generateCourseAutoTags(curr)).map((tag, tagIdx) => (
                      <span key={tagIdx} className="px-2 py-0.5 bg-white text-teal-800 text-xs font-semibold rounded-lg border border-teal-100 shadow-2xs">
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap gap-2 mb-8">
                  {curr.assignedBatches.length > 0 ? (
                    curr.assignedBatches.slice(0, 2).map((batch, idx) => (
                      <div key={idx} className="flex items-center gap-1.5 px-3 py-1 bg-teal-50 text-teal-700 text-xs font-bold rounded-full border border-teal-100">
                        {batch}
                      </div>
                    ))
                  ) : (
                    <span className="text-xs text-slate-500 font-bold">Not published to a class yet</span>
                  )}
                  {curr.assignedBatches.length > 2 && (
                    <span className="text-xs text-slate-500 font-bold">+{curr.assignedBatches.length - 2} more</span>
                  )}
                </div>

                <div className="mt-auto pt-6 border-t border-slate-50 flex items-center justify-between gap-3">
                  <div className="flex gap-2">
                    <button
                      onClick={() => openPublish(curr)}
                      className="px-3 h-[44px] bg-teal-600 text-white rounded-md hover:bg-teal-700 transition-all text-sm font-semibold whitespace-nowrap"
                      title="Choose the classes that get this curriculum"
                    >
                      {curr.status === 'deployed' ? 'Classes' : 'Publish to classes'}
                    </button>
                    <button
                      onClick={() => openEditCurriculum(curr)}
                      className="p-3 bg-slate-50 text-slate-500 rounded-md hover:bg-slate-100 hover:text-teal-600 transition-all border border-slate-100"
                      title="Edit Curriculum"
                    >
                      <Edit2 size={18} />
                    </button>
                    <button
                      onClick={() => handleDeleteCurriculum(curr)}
                      className="p-3 bg-slate-50 text-slate-500 rounded-md hover:bg-red-50 hover:text-red-600 transition-all border border-slate-100"
                      title="Delete Curriculum"
                      aria-label={`Delete ${curr.name}`}
                    >
                      <Trash2 size={18} />
                    </button>
                  </div>
                  <div className="text-right">
                    <p className="text-xs font-bold text-slate-500">Last Updated</p>
                    <p className="text-xs font-bold text-slate-600">{curr.lastUpdated}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      ) : activeTab === 'batches' ? (
        <>
          {/* Batch View */}
          <div className="flex flex-col sm:flex-row gap-4 mb-6">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
              <input 
                type="text" 
                value={batchSearch}
                onChange={(e) => setBatchSearch(e.target.value)}
                placeholder="Search batches..." 
                className="w-full pl-10 pr-4 h-11.5 bg-white border border-slate-300 rounded-md text-sm focus:ring-2 focus:ring-teal-500/20 transition-all"
              />
            </div>
            <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1">
              {(['all', 'assigned', 'unassigned'] as const).map((filter) => (
                <button
                  key={filter}
                  onClick={() => setBatchFilter(filter)}
                  className={`px-4 py-2.5 rounded-md text-sm font-medium capitalize transition-all whitespace-nowrap ${
                    batchFilter === filter 
                      ? 'bg-teal-600 text-white' 
                      : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {filter}
                </button>
              ))}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto no-scrollbar">
            <table className="w-full text-left border-collapse min-w-[600px]">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200">
                  <th className="px-6 py-4 text-xs font-bold text-slate-500 uppercase tracking-wide">Batch Name</th>
                  <th className="px-6 py-4 text-xs font-bold text-slate-500 uppercase tracking-wide">Year / Group</th>
                  <th className="px-6 py-4 text-xs font-bold text-slate-500 uppercase tracking-wide">Students</th>
                  <th className="px-6 py-4 text-xs font-bold text-slate-500 uppercase tracking-wide">Assigned Curriculum</th>
                  <th className="px-6 py-4 text-xs font-bold text-slate-500 uppercase tracking-wide text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(isLoading || filteredBatches.length === 0) && (
                  <tr>
                    <td colSpan={5}>
                      {listStatus(filteredBatches.length === 0, batches.length === 0 ? 'No batches yet. Click "New Batch" to create one.' : 'No batches match your filters.')}
                    </td>
                  </tr>
                )}
                {!isLoading && filteredBatches.map((batch) => {
                  const assignedCurriculum = curriculums.find(c => c.id === batch.curriculumId);
                  return (
                    <tr key={batch.id} className="hover:bg-slate-50/50 transition-colors group">
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-lg bg-teal-50 text-teal-600 flex items-center justify-center font-bold text-xs">
                            {batch.name.charAt(0)}
                          </div>
                          <span className="font-bold text-slate-900">{batch.name}</span>
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        <div className="flex flex-col">
                          <span className="text-sm font-medium text-slate-700">{batch.academicYear}</span>
                          <span className="text-xs text-slate-500 font-bold">{batch.groupId || 'No Group'}</span>
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        <span className="text-sm text-slate-600 flex items-center gap-1.5">
                          <Users size={14} className="text-slate-400" />
                          {batch.studentCount} Students
                        </span>
                      </td>
                      <td className="px-6 py-4">
                        {assignedCurriculum ? (
                          <div className="flex items-center gap-2">
                            <span className="px-3 py-1 bg-teal-50 text-teal-700 text-xs font-semibold rounded-full border border-teal-100">
                              {assignedCurriculum.name}
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-500">No curriculum assigned</span>
                        )}
                      </td>
                      <td className="px-6 py-4 text-right">
                        <div className="flex justify-end gap-2 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                          <button 
                            onClick={() => openBatchModal(batch)}
                            className="p-2 text-slate-500 hover:text-teal-600 hover:bg-teal-50 rounded-lg transition-all"
                          >
                            <Edit2 size={16} />
                          </button>
                          {archiveSettings.groupArchive && (
                            <button
                              onClick={() => handleArchiveBatch(batch)}
                              className="p-2 text-slate-500 hover:text-amber-700 hover:bg-amber-50 rounded-lg transition-all"
                              title="Archive group"
                              aria-label={`Archive ${batch.name}`}
                            >
                              <Archive size={16} />
                            </button>
                          )}
                          <button 
                            onClick={() => handleDeleteBatch(batch.id)}
                            className="p-2 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded-lg transition-all"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <>
          {/* Course Instances View */}
          <div className="flex flex-col lg:flex-row gap-4 mb-6">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
              <input 
                type="text" 
                value={instanceSearch}
                onChange={(e) => setInstanceSearch(e.target.value)}
                placeholder="Search instances by course name or ID..." 
                className="w-full pl-10 pr-4 h-11.5 bg-white border border-slate-300 rounded-md text-sm focus:ring-2 focus:ring-teal-500/20 transition-all"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <select 
                value={instanceYearFilter}
                onChange={(e) => setInstanceYearFilter(e.target.value)}
                className="px-4 h-11.5 bg-white border border-slate-300 rounded-md text-sm font-medium text-slate-600 outline-none focus:ring-2 focus:ring-teal-500/20 transition-all"
              >
                <option>All Years</option>
                <option>2023-2024</option>
                <option>2024-2025</option>
              </select>
              <select 
                value={instanceBatchFilter}
                onChange={(e) => setInstanceBatchFilter(e.target.value)}
                className="px-4 h-11.5 bg-white border border-slate-300 rounded-md text-sm font-medium text-slate-600 outline-none focus:ring-2 focus:ring-teal-500/20 transition-all"
              >
                <option value="All Batches">All Batches</option>
                {batches.map(b => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {listStatus(filteredInstances.length === 0, courseInstances.length === 0 ? 'No course instances yet. Click "New Instance" to create one.' : 'No course instances match your filters.')}
            {!isLoading && filteredInstances.map((inst) => {
              const batch = batches.find(b => b.id === inst.batchId);
              const curriculum = curriculums.find(c => c.id === inst.curriculumId);
              return (
                <div key={inst.id} className="bg-white border border-slate-200 rounded-xl p-6 hover:border-teal-200 transition-all flex flex-col">
                  <div className="flex justify-between items-start mb-4">
                    <div>
                      <h3 className="text-lg font-bold text-slate-900">{inst.courseName}</h3>
                      <p className="text-xs text-slate-500 font-mono">{inst.courseId}</p>
                    </div>
                    <div className="flex items-center gap-1">
                      <span className="px-2 py-1 bg-slate-100 text-slate-600 text-xs font-bold rounded-md">
                        {inst.academicYear}
                      </span>
                      {archiveSettings.groupArchive && (
                        <button
                          onClick={() => handleArchiveInstance(inst)}
                          className="p-1.5 text-slate-500 hover:text-amber-700 hover:bg-amber-50 rounded-lg transition-all"
                          title="Archive class"
                          aria-label={`Archive ${inst.courseName}`}
                        >
                          <Archive size={14} />
                        </button>
                      )}
                      <button
                        onClick={() => handleDeleteInstance(inst)}
                        className="p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded-lg transition-all"
                        title="Delete Instance"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                  
                  <div className="space-y-3 mb-6 flex-1">
                    <div className="flex items-center gap-2 text-sm text-slate-600">
                      <Layers size={16} className="text-slate-400" />
                      <span>Batch: <span className="font-semibold">{batch?.name || 'Unknown'}</span></span>
                    </div>
                    {curriculum && (
                      <div className="flex items-center gap-2 text-sm text-slate-600">
                        <BookOpen size={16} className="text-slate-400" />
                        <span>Curriculum: <span className="font-semibold text-teal-600">{curriculum.name}</span> <span className="text-xs text-slate-500 font-mono ml-1">({curriculum.id})</span></span>
                      </div>
                    )}
                    <div className="flex items-center gap-2 text-sm text-slate-600">
                      <Users size={16} className="text-slate-400" />
                      <span>Students: <span className="font-semibold">{inst.studentIds.length + (inst.extraStudentIds?.length ?? 0)}</span></span>
                    </div>
                    <div className="flex items-center gap-2 text-sm text-slate-600">
                      <GraduationCap size={16} className="text-slate-400 shrink-0" />
                      <span className="min-w-0 truncate">Teachers: <span className="font-semibold">{teacherNames(inst).join(', ') || 'None yet'}</span></span>
                      <button onClick={() => openTeacherPicker(inst)} className="ml-auto text-xs font-bold text-teal-700 hover:underline shrink-0">Change</button>
                    </div>
                    {inst.groupId && (
                      <div className="flex items-center gap-2 text-sm text-slate-600">
                        <Users size={16} className="text-slate-400" />
                        <span>Group: <span className="font-semibold">{inst.groupId}</span></span>
                      </div>
                    )}
                    <div className="flex items-center gap-2 text-sm text-slate-600">
                      <ShieldCheck size={16} className="text-slate-400" />
                      <span>Visibility:</span>
                      <select
                        value={inst.visibility || 'internal'}
                        onChange={(e) => handleVisibilityChange(inst, e.target.value as CourseVisibility)}
                        className="px-2 py-1 bg-white border border-slate-300 rounded-md text-xs font-semibold text-slate-700 outline-none focus:ring-2 focus:ring-teal-500/20"
                        title="Students only see courses with Student visibility"
                      >
                        <option value="student">Student</option>
                        <option value="internal">Internal</option>
                        <option value="archived">Archived</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2 mb-6">
                    {/* The class's own list, then (multi-class on) students added to the class outside it. */}
                    {[...inst.studentIds.map(id => ({ id, extra: false })), ...(inst.extraStudentIds ?? []).map(id => ({ id, extra: true }))].slice(0, 3).map(({ id, extra }) => {
                      const student = students.find(s => s.id === id);
                      return (
                        <div
                          key={`${extra ? 'x' : 'l'}-${id}`}
                          className={`flex items-center gap-1.5 px-2 py-1 text-xs font-bold rounded-full border ${extra ? 'bg-indigo-50 text-indigo-700 border-indigo-100' : 'bg-teal-50 text-teal-700 border-teal-100'}`}
                          title={extra ? 'Also in this class (added as an extra class)' : undefined}
                        >
                          {student?.name || id}
                          <button
                            onClick={() => (extra ? removeExtraStudentFromInstance(inst, id) : removeStudentFromInstance(inst.id, id))}
                            className="hover:text-red-600"
                          >
                            <X size={10} />
                          </button>
                        </div>
                      );
                    })}
                    {inst.studentIds.length + (inst.extraStudentIds?.length ?? 0) > 3 && (
                      <span className="text-xs text-slate-500 font-bold">+{inst.studentIds.length + (inst.extraStudentIds?.length ?? 0) - 3} more</span>
                    )}
                  </div>

                  <button 
                    onClick={() => {
                      setSelectedInstance(inst);
                      setShowAssignStudentModal(true);
                    }}
                    className="w-full py-2.5 bg-slate-50 text-slate-600 text-sm font-bold rounded-xl hover:bg-teal-50 hover:text-teal-600 transition-all flex items-center justify-center gap-2"
                  >
                    <Plus size={18} />
                    Assign Students
                  </button>
                  <label className={`mt-2 w-full py-2.5 bg-slate-50 text-slate-600 text-sm font-bold rounded-xl hover:bg-teal-50 hover:text-teal-600 transition-all flex items-center justify-center gap-2 ${uploadingInstanceId === inst.id ? 'opacity-50 pointer-events-none' : 'cursor-pointer'}`}>
                    <Upload size={18} />
                    {uploadingInstanceId === inst.id ? 'Uploading...' : 'Upload Course Material'}
                    <input
                      type="file"
                      accept={COURSE_FILE_TYPES.join(',')}
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) handleInstanceFileUpload(inst, file);
                      }}
                    />
                  </label>
                  <p className="mt-1.5 text-center text-[11px] text-slate-400" data-testid="course-file-hint">{COURSE_FILE_HINT}</p>
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* Multi-class step 6: archived groups and classes (history), when archiving is on. */}
      {archiveSettings.groupArchive && activeTab !== 'curriculums' && (
        <div className="mt-8">
          <ArchivedGroupsPanel refreshKey={archiveRefresh} onRestored={() => { loadAll(); }} />
        </div>
      )}


      {/* Batch Modal (Create/Edit) */}
      {showBatchModal && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/40">
          <div className="bg-white rounded-xl w-full max-w-md shadow-xl animate-slide-in">
            <div className="p-6">
              <div className="flex justify-between items-center mb-6">
                <h2 className="text-2xl font-bold text-slate-900">{editingBatch ? 'Edit Batch' : 'New Batch'}</h2>
                <button onClick={() => setShowBatchModal(false)} className="p-2 text-slate-500 hover:bg-slate-50 rounded-full transition-colors">
                  <X size={20} />
                </button>
              </div>
              
              <div className="space-y-6">
                <div>
                  <label className="block text-sm font-bold text-slate-700 mb-2">Batch Name</label>
                  <input 
                    type="text" 
                    value={batchForm.name}
                    onChange={(e) => setBatchForm(prev => ({ ...prev, name: e.target.value }))}
                    className="w-full px-4 h-11 bg-white border border-slate-300 rounded-md focus:ring-2 focus:ring-teal-500/20" 
                    placeholder="e.g. Batch E - 2024" 
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-bold text-slate-700 mb-2">Academic Year</label>
                    <select 
                      value={batchForm.academicYear}
                      onChange={(e) => setBatchForm(prev => ({ ...prev, academicYear: e.target.value }))}
                      className="w-full px-4 h-11 bg-white border border-slate-300 rounded-md focus:ring-2 focus:ring-teal-500/20"
                    >
                      <option>2023-2024</option>
                      <option>2024-2025</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-bold text-slate-700 mb-2">Group ID</label>
                    <input 
                      type="text" 
                      value={batchForm.groupId}
                      onChange={(e) => setBatchForm(prev => ({ ...prev, groupId: e.target.value }))}
                      className="w-full px-4 h-11 bg-white border border-slate-300 rounded-md focus:ring-2 focus:ring-teal-500/20" 
                      placeholder="e.g. Group A" 
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-bold text-slate-700 mb-2">Student Count</label>
                  <input 
                    type="number" 
                    value={batchForm.studentCount}
                    onChange={(e) => setBatchForm(prev => ({ ...prev, studentCount: parseInt(e.target.value) || 0 }))}
                    className="w-full px-4 h-11 bg-white border border-slate-300 rounded-md focus:ring-2 focus:ring-teal-500/20" 
                    placeholder="0" 
                  />
                </div>
              </div>

              <div className="flex gap-4 mt-10">
                <button 
                  onClick={() => setShowBatchModal(false)}
                  className="flex-1 px-6 py-3 border border-slate-200 rounded-md font-bold text-slate-600 hover:bg-slate-50 transition-colors"
                >
                  Cancel
                </button>
                <button 
                  onClick={handleSaveBatch}
                  disabled={!batchForm.name || isSaving}
                  className="flex-1 px-6 py-3 bg-teal-600 hover:bg-teal-700 text-white rounded-md font-bold transition-all disabled:opacity-50 disabled:hover:scale-100"
                >
                  {editingBatch ? 'Save Changes' : 'Create Batch'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Curriculum window: 3 steps (1 Details, 2 Lessons and files, 3 Classes) */}
      {showUploadModal && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/40">
          <div className="bg-white rounded-xl w-full max-w-2xl shadow-xl animate-slide-in max-h-[90vh] overflow-y-auto" role="dialog" aria-label={editingCurriculum ? 'Edit curriculum' : 'New curriculum'}>
            <div className="p-6">
              <div className="flex justify-between items-center mb-4">
                <h2 className="text-2xl font-bold text-slate-900">{editingCurriculum ? editingCurriculum.name || 'Edit curriculum' : 'New curriculum'}</h2>
                <button onClick={closeCurriculumWindow} aria-label="Close" className="p-2 text-slate-500 hover:bg-slate-50 rounded-full transition-colors">
                  <X size={20} />
                </button>
              </div>

              <ol className="flex items-center gap-2 mb-8" aria-label="Steps">
                {(['Details', 'Lessons and files', 'Classes'] as const).map((label, i) => {
                  const n = (i + 1) as 1 | 2 | 3;
                  const reachable = n < wizardStep || (n === 2 && !!curriculumForm.name && !!curriculumForm.summary) || (n === 3 && !!editingCurriculum);
                  return (
                    <li key={label} className="flex-1">
                      <button
                        type="button"
                        data-step={n}
                        aria-current={wizardStep === n ? 'step' : undefined}
                        disabled={isSaving || publishing || (n !== wizardStep && !reachable)}
                        onClick={() => {
                          if (n === 3 && editingCurriculum && wizardStep !== 3) { setWizardStep(3); void loadClassOptions(editingCurriculum.id); } else setWizardStep(n);
                        }}
                        className={`w-full text-left px-3 py-2 rounded-md border text-sm font-semibold transition-colors disabled:opacity-50 ${
                          wizardStep === n ? 'border-teal-600 bg-teal-50 text-teal-800' : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        <span className="block text-xs font-bold opacity-70">Step {n}</span>
                        {label}
                      </button>
                    </li>
                  );
                })}
              </ol>

              {wizardStep === 1 && (
                <div className="space-y-5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="cur-name" className="block text-sm font-bold text-slate-700 mb-2">Curriculum name</label>
                      <input id="cur-name" type="text" value={curriculumForm.name}
                        onChange={(e) => setCurriculumForm(prev => ({ ...prev, name: e.target.value }))}
                        className="w-full px-4 h-11 bg-white border border-slate-300 rounded-md focus:ring-2 focus:ring-teal-500/20" placeholder="e.g. Grade 7 Science" />
                    </div>
                    <div>
                      <label htmlFor="cur-subject" className="block text-sm font-bold text-slate-700 mb-2">Subject</label>
                      <input id="cur-subject" type="text" value={curriculumForm.courseName}
                        onChange={(e) => setCurriculumForm(prev => ({ ...prev, courseName: e.target.value }))}
                        className="w-full px-4 h-11 bg-white border border-slate-300 rounded-md focus:ring-2 focus:ring-teal-500/20" placeholder="e.g. Science" />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="cur-level" className="block text-sm font-bold text-slate-700 mb-2">Grade or level</label>
                      <input id="cur-level" type="text" value={curriculumForm.level}
                        onChange={(e) => setCurriculumForm(prev => ({ ...prev, level: e.target.value }))}
                        className="w-full px-4 h-11 bg-white border border-slate-300 rounded-md focus:ring-2 focus:ring-teal-500/20" placeholder="e.g. Grade 7" />
                    </div>
                    <div>
                      <label htmlFor="cur-type" className="block text-sm font-bold text-slate-700 mb-2">System</label>
                      <select id="cur-type" value={curriculumForm.type}
                        onChange={(e) => setCurriculumForm(prev => ({ ...prev, type: e.target.value }))}
                        className="w-full px-4 h-11 bg-white border border-slate-300 rounded-md focus:ring-2 focus:ring-teal-500/20">
                        <option>National</option>
                        <option>IGCSE</option>
                        <option>IB</option>
                        <option>American</option>
                        <option>Other</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label htmlFor="cur-summary" className="block text-sm font-bold text-slate-700 mb-2">Short summary</label>
                    <textarea id="cur-summary" value={curriculumForm.summary}
                      onChange={(e) => setCurriculumForm(prev => ({ ...prev, summary: e.target.value }))}
                      rows={2} className="w-full px-4 py-3 bg-white border border-slate-300 rounded-md focus:ring-2 focus:ring-teal-500/20 resize-none"
                      placeholder="What students learn in this curriculum. The tutor reads this too." />
                  </div>
                  <div>
                    <p className="block text-sm font-bold text-slate-700 mb-2">Teaching languages</p>
                    <div className="flex flex-wrap gap-2">
                      {['English', 'Arabic', 'French', 'Spanish', 'German'].map(lang => (
                        <button key={lang} type="button" aria-pressed={curriculumForm.languages.includes(lang)}
                          onClick={() => {
                            const langs = curriculumForm.languages.includes(lang)
                              ? curriculumForm.languages.filter(l => l !== lang)
                              : [...curriculumForm.languages, lang];
                            setCurriculumForm(prev => ({ ...prev, languages: langs }));
                          }}
                          className={`px-3 py-1 rounded-lg text-xs font-bold border transition-all ${
                            curriculumForm.languages.includes(lang) ? 'bg-teal-600 border-teal-600 text-white' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}>
                          {lang}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {wizardStep === 2 && (
                <div className="space-y-6">
                <div>
                  <div className="flex justify-between items-center mb-4">
                    <label className="text-sm font-bold text-slate-700">Lessons</label>
                    <button 
                      onClick={addChapter}
                      className="text-teal-600 text-xs font-bold flex items-center gap-1 hover:underline"
                    >
                      <Plus size={14} /> Add lesson
                    </button>
                  </div>
                  
                  <div className="space-y-3">
                    {chapters.map((chapter, idx) => (
                      <div key={chapter.id} className="border border-slate-200 rounded-xl overflow-hidden">
                        <div 
                          className="p-4 bg-slate-50 flex items-center justify-between cursor-pointer"
                          onClick={() => toggleChapter(chapter.id)}
                        >
                          <div className="flex items-center gap-3">
                            <span className="w-6 h-6 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-xs font-bold text-slate-500">
                              {idx + 1}
                            </span>
                            <input 
                              type="text"
                              value={chapter.title}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => updateChapter(chapter.id, { title: e.target.value })}
                              placeholder="Lesson title"
                              className="bg-transparent font-medium text-slate-900 border-none focus:ring-0 p-0 placeholder:text-slate-400"
                            />
                          </div>
                          <div className="flex items-center gap-2">
                            <button 
                              onClick={(e) => {
                                e.stopPropagation();
                                removeChapter(chapter.id);
                              }}
                              className="p-1.5 text-slate-500 hover:text-red-500 transition-colors"
                            >
                              <Trash2 size={16} />
                            </button>
                            {expandedChapters.includes(chapter.id) ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                          </div>
                        </div>
                        
                        {expandedChapters.includes(chapter.id) && (
                          <div className="p-4 bg-white space-y-4 animate-slide-in">
                            <textarea 
                              value={chapter.description}
                              onChange={(e) => updateChapter(chapter.id, { description: e.target.value })}
                              rows={2}
                              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md text-xs focus:ring-2 focus:ring-teal-500/20 resize-none" 
                              placeholder="What this lesson covers (optional)"
                            />
                            
                            <div className="space-y-2">
                              <p className="text-xs font-bold text-slate-500">Files</p>
                              <div className="flex flex-wrap gap-2">
                                  {chapter.uploads.map((file, fIdx) => (
                                    <div 
                                      key={fIdx} 
                                      title={fileStates[file]?.detail || file}
                                      className="flex items-center gap-2 px-3 py-1.5 bg-slate-100 text-slate-700 text-xs font-medium rounded-lg border border-slate-200 transition-all"
                                    >
                                      <FileText size={12} />
                                      {uploadLabel(file)}
                                      {fileStates[file] && FILE_STATE_LABEL[fileStates[file].state] && (
                                        <span
                                          data-file-state={fileStates[file].state}
                                          className={`px-1.5 py-0.5 rounded text-[11px] font-bold ${
                                            FILE_STATE_LABEL[fileStates[file].state].tone === 'ok' ? 'bg-emerald-50 text-emerald-700'
                                              : FILE_STATE_LABEL[fileStates[file].state].tone === 'bad' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700'
                                          }`}
                                        >
                                          {FILE_STATE_LABEL[fileStates[file].state].text}
                                        </span>
                                      )}
                                      <button 
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          removeUpload(chapter.id, file);
                                        }} 
                                        className="hover:text-red-500 ml-1"
                                      >
                                        <X size={12} />
                                      </button>
                                    </div>
                                  ))}
                                  {(pendingFiles[chapter.id] || []).map((file, fIdx) => (
                                    <div 
                                      key={`pending-${fIdx}`} 
                                      onClick={() => handleOpenMaterial(file)}
                                      title="Uploads when you save or go to the next step"
                                      className="flex items-center gap-2 px-3 py-1.5 bg-slate-100 text-slate-700 text-xs font-medium rounded-lg border border-dashed border-slate-300 cursor-pointer hover:bg-white hover:border-teal-200 transition-all"
                                    >
                                      <FileText size={12} />
                                      {file.name}
                                      <button 
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          removePendingFile(chapter.id, file);
                                        }} 
                                        className="hover:text-red-500 ml-1"
                                      >
                                        <X size={12} />
                                      </button>
                                    </div>
                                  ))}
                                <label className="px-3 py-1.5 bg-teal-50 text-teal-700 text-xs font-bold rounded-lg border border-teal-100 cursor-pointer hover:bg-teal-100 flex items-center gap-1">
                                  <Upload size={12} />
                                  Upload
                                  <input 
                                    type="file" 
                                    accept=".pdf,.txt,.docx,.pptx,.mp3,.wav,.ogg,.flac,.aac,.m4a,.mp4,.webm"
                                    className="hidden" 
                                    onChange={(e) => {
                                      const file = e.target.files?.[0];
                                      e.target.value = '';
                                      if (file) handleFileUpload(chapter.id, file);
                                    }}
                                  />
                                </label>
                              </div>
                            </div>

                            <div className="pt-3 border-t border-slate-100">
                              <ChapterQuizEditor
                                questions={chapter.quiz?.questions || []}
                                onChange={(questions) => updateChapter(chapter.id, { quiz: questions.length ? { questions } : undefined })}
                                onGenerate={editingCurriculum?.chapters?.some(c => c.id === chapter.id) ? async () => {
                                  try {
                                    const draft = await generateChapterQuiz(editingCurriculum.id, chapter.id, 5);
                                    toast.success('Quiz drafted', 'Check the questions and right answers, then save.');
                                    return draft.questions;
                                  } catch (err) {
                                    toast.error('Could not draft a quiz', errorMessage(err));
                                    return chapter.quiz?.questions || [];
                                  }
                                } : undefined}
                                generateHint={editingCurriculum?.chapters?.some(c => c.id === chapter.id) ? undefined : 'Save the curriculum once, then AI can draft a quiz from this lesson.'}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                    {chapters.length === 0 && (
                      <div className="p-6 border-2 border-dashed border-slate-100 rounded-xl text-center">
                        <p className="text-sm text-slate-500">No lessons yet. Click "Add lesson", then add its files.</p>
                      </div>
                    )}
                  </div>
                </div>
                  {pendingDocuments && (
                    <label className="flex items-start gap-3 p-3 rounded-md border border-amber-200 bg-amber-50 text-sm text-slate-800 cursor-pointer">
                      <input type="checkbox" checked={rightsAttested} onChange={(e) => setRightsAttested(e.target.checked)} className="mt-0.5 h-4 w-4" />
                      <span>I have the right to upload these files, and Enara may read them so the tutor can use them.</span>
                    </label>
                  )}
                  <p className="text-xs text-slate-500">PDF, Word, PowerPoint, text and audio up to 50 MB; MP4 or WebM videos up to 1 GB.</p>
                </div>
              )}

              {wizardStep === 3 && (
                <div className="space-y-3">
                  <p className="text-sm text-slate-600">
                    Tick the classes that get this curriculum. Students in them see it right away, and the tutor uses its files.
                    {editingCurriculum?.status !== 'deployed' && ' It is published when you press the button.'}
                  </p>
                  {classOptions === null && <p className="text-sm text-slate-500" role="status">Loading your classes…</p>}
                  {classOptions?.length === 0 && (
                    <p className="text-sm text-slate-700 p-4 rounded-md bg-slate-50 border border-slate-200">
                      {schoolAdmin ? 'There are no classes yet. Create one in the Course Instances tab, then come back.' : "You don't teach any class yet. Ask your school admin to add you to a class."}
                    </p>
                  )}
                  {classOptions?.map((c) => (
                    <label key={c.id} className="flex items-center gap-3 p-3 rounded-md border border-slate-200 hover:bg-slate-50 cursor-pointer">
                      <input
                        type="checkbox"
                        className="h-4 w-4"
                        checked={pickedClasses.includes(c.id)}
                        onChange={(e) => setPickedClasses(prev => (e.target.checked ? [...prev, c.id] : prev.filter(id => id !== c.id)))}
                      />
                      <span className="flex-1 min-w-0">
                        <span className="block text-sm font-semibold text-slate-900 truncate">{c.courseName}</span>
                        <span className="block text-xs text-slate-500 truncate">
                          {[c.batchName, c.academicYear].filter(Boolean).join(' · ')}
                          {c.curriculumName && !pickedClasses.includes(c.id) && ` · now uses ${c.curriculumName}`}
                          {c.curriculumName && pickedClasses.includes(c.id) && ` · replaces ${c.curriculumName}`}
                        </span>
                      </span>
                      {c.linked && <span className="text-xs font-bold text-emerald-700">Published</span>}
                    </label>
                  ))}
                </div>
              )}

              {videoProgress && (
                <p role="status" aria-live="polite" className="mt-6 text-sm font-semibold text-teal-700">
                  {videoProgress}. Keep this tab open.
                </p>
              )}

              <div className="flex flex-col-reverse sm:flex-row gap-3 mt-8">
                {wizardStep > 1 && (
                  <button type="button" onClick={() => setWizardStep((wizardStep - 1) as 1 | 2)} disabled={isSaving || publishing}
                    className="px-5 py-3 border border-slate-200 rounded-md font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50">
                    Back
                  </button>
                )}
                <div className="flex-1" />
                {wizardStep === 1 && (
                  <button type="button" onClick={() => setWizardStep(2)} disabled={!curriculumForm.name || !curriculumForm.summary}
                    className="px-6 py-3 bg-teal-600 hover:bg-teal-700 text-white rounded-md font-bold disabled:opacity-50">
                    Next: lessons and files
                  </button>
                )}
                {wizardStep === 2 && (
                  <>
                    <button type="button" onClick={saveDraftAndClose} disabled={isSaving || (pendingDocuments && !rightsAttested)}
                      className="px-6 py-3 border border-slate-200 rounded-md font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50 flex items-center justify-center gap-2">
                      <Database size={16} />
                      {isSaving ? 'Saving…' : editingCurriculum?.status === 'deployed' ? 'Save changes' : 'Save draft'}
                    </button>
                    <button type="button" onClick={saveAndChooseClasses} disabled={isSaving || chapters.length === 0 || (pendingDocuments && !rightsAttested)}
                      title={chapters.length === 0 ? 'Add at least one lesson first' : undefined}
                      className="px-6 py-3 bg-teal-600 hover:bg-teal-700 text-white rounded-md font-bold disabled:opacity-50">
                      {isSaving ? 'Saving…' : 'Next: choose classes'}
                    </button>
                  </>
                )}
                {wizardStep === 3 && (
                  <button type="button" onClick={publishToPickedClasses}
                    disabled={publishing || classOptions === null || (pickedClasses.length === 0 && !classOptions.some(c => c.linked))}
                    className="px-6 py-3 bg-teal-600 hover:bg-teal-700 text-white rounded-md font-bold disabled:opacity-50">
                    {publishing ? 'Publishing…'
                      : pickedClasses.length === 0 ? 'Take off all classes'
                      : `Publish to ${pickedClasses.length} ${pickedClasses.length === 1 ? 'class' : 'classes'}`}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Class teachers */}
      {teacherTarget && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/40" role="dialog" aria-label="Class teachers">
          <div className="bg-white rounded-xl w-full max-w-md shadow-xl p-6">
            <h2 className="text-xl font-bold text-slate-900">Class teachers</h2>
            <p className="text-sm text-slate-500 mt-1">{teacherTarget.courseName}. Teachers can publish curricula to the classes they teach.</p>
            <div className="mt-4 space-y-2 max-h-[50vh] overflow-y-auto">
              {staff.length === 0 && <p className="text-sm text-slate-600">No teacher accounts yet. Invite teachers from People first.</p>}
              {staff.map((u) => (
                <label key={u.id} className="flex items-center gap-3 p-3 rounded-md border border-slate-200 hover:bg-slate-50 cursor-pointer">
                  <input type="checkbox" className="h-4 w-4" checked={pickedTeachers.includes(u.id)}
                    onChange={(e) => setPickedTeachers(prev => (e.target.checked ? [...prev, u.id] : prev.filter(id => id !== u.id)))} />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-slate-900 truncate">{u.name || u.email}</span>
                    <span className="block text-xs text-slate-500 truncate">{u.email}</span>
                  </span>
                </label>
              ))}
            </div>
            <div className="mt-5 flex justify-end gap-3">
              <button onClick={() => setTeacherTarget(null)} className="px-4 py-2 rounded-md border border-slate-300 text-sm font-semibold">Cancel</button>
              <button onClick={saveClassTeachers} disabled={isSaving} className="px-4 py-2 rounded-md bg-teal-600 text-white text-sm font-semibold disabled:opacity-50">
                {isSaving ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Instance Modal (Create) */}
      {showInstanceModal && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/40">
          <div className="bg-white rounded-xl w-full max-w-md shadow-xl animate-slide-in">
            <div className="p-6">
              <div className="flex justify-between items-center mb-6">
                <h2 className="text-2xl font-bold text-slate-900">New Course Instance</h2>
                <button onClick={() => setShowInstanceModal(false)} className="p-2 text-slate-500 hover:bg-slate-50 rounded-full transition-colors">
                  <X size={20} />
                </button>
              </div>
              
              <div className="space-y-6">
                <div>
                  <label className="block text-sm font-bold text-slate-700 mb-2">Course ID</label>
                  <input 
                    type="text" 
                    value={instanceForm.courseId}
                    onChange={(e) => setInstanceForm(prev => ({ ...prev, courseId: e.target.value }))}
                    className="w-full px-4 h-11 bg-white border border-slate-300 rounded-md focus:ring-2 focus:ring-teal-500/20" 
                    placeholder="e.g. MATH101" 
                  />
                </div>
                <div>
                  <label className="block text-sm font-bold text-slate-700 mb-2">Course Name</label>
                  <input 
                    type="text" 
                    value={instanceForm.courseName}
                    onChange={(e) => setInstanceForm(prev => ({ ...prev, courseName: e.target.value }))}
                    className="w-full px-4 h-11 bg-white border border-slate-300 rounded-md focus:ring-2 focus:ring-teal-500/20" 
                    placeholder="e.g. Algebra Fundamentals" 
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-bold text-slate-700 mb-2">Academic Year</label>
                    <select 
                      value={instanceForm.academicYear}
                      onChange={(e) => setInstanceForm(prev => ({ ...prev, academicYear: e.target.value }))}
                      className="w-full px-4 h-11 bg-white border border-slate-300 rounded-md focus:ring-2 focus:ring-teal-500/20"
                    >
                      <option>2023-2024</option>
                      <option>2024-2025</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-bold text-slate-700 mb-2">Batch</label>
                    <select 
                      value={instanceForm.batchId}
                      onChange={(e) => setInstanceForm(prev => ({ ...prev, batchId: e.target.value }))}
                      className="w-full px-4 h-11 bg-white border border-slate-300 rounded-md focus:ring-2 focus:ring-teal-500/20"
                    >
                      <option value="">Select Batch</option>
                      {batches.map(b => (
                        <option key={b.id} value={b.id}>{b.name}</option>
                      ))}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-bold text-slate-700 mb-2">Curriculum (optional, published only)</label>
                  <select 
                    value={instanceForm.curriculumId}
                    onChange={(e) => setInstanceForm(prev => ({ ...prev, curriculumId: e.target.value }))}
                    className="w-full px-4 h-11 bg-white border border-slate-300 rounded-md focus:ring-2 focus:ring-teal-500/20"
                  >
                    <option value="">Select Curriculum</option>
                    {curriculums.filter(c => c.status === 'deployed').map(c => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-bold text-slate-700 mb-2">Group ID (Optional)</label>
                  <input 
                    type="text" 
                    value={instanceForm.groupId}
                    onChange={(e) => setInstanceForm(prev => ({ ...prev, groupId: e.target.value }))}
                    className="w-full px-4 h-11 bg-white border border-slate-300 rounded-md focus:ring-2 focus:ring-teal-500/20" 
                    placeholder="e.g. Group A" 
                  />
                </div>
                <div>
                  <label className="block text-sm font-bold text-slate-700 mb-2">Visibility</label>
                  <select 
                    value={instanceForm.visibility}
                    onChange={(e) => setInstanceForm(prev => ({ ...prev, visibility: e.target.value as CourseVisibility }))}
                    className="w-full px-4 h-11 bg-white border border-slate-300 rounded-md focus:ring-2 focus:ring-teal-500/20"
                  >
                    <option value="student">Student (visible to assigned students)</option>
                    <option value="internal">Internal (staff only)</option>
                    <option value="archived">Archived</option>
                  </select>
                </div>
              </div>

              <div className="flex gap-4 mt-10">
                <button 
                  onClick={() => setShowInstanceModal(false)}
                  className="flex-1 px-6 py-3 border border-slate-200 rounded-md font-bold text-slate-600 hover:bg-slate-50 transition-colors"
                >
                  Cancel
                </button>
                <button 
                  onClick={handleSaveInstance}
                  disabled={!instanceForm.courseId || !instanceForm.courseName || !instanceForm.batchId || isSaving}
                  className="flex-1 px-6 py-3 bg-teal-600 hover:bg-teal-700 text-white rounded-md font-bold transition-all disabled:opacity-50 disabled:hover:scale-100"
                >
                  Create Instance
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Assign Student Modal */}
      {showAssignStudentModal && selectedInstance && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/40">
          <div className="bg-white rounded-xl w-full max-w-md shadow-xl animate-slide-in overflow-hidden">
            <div className="p-6 border-b border-slate-100 flex justify-between items-center">
              <div>
                <h2 className="text-xl font-bold text-slate-900">Assign Students</h2>
                <p className="text-sm text-slate-500 mt-1">Instance: {selectedInstance.courseName}</p>
              </div>
              <button onClick={() => setShowAssignStudentModal(false)} className="p-2 text-slate-500 hover:bg-slate-50 rounded-full transition-colors">
                <X size={20} />
              </button>
            </div>
            <div className="p-6 space-y-3 max-h-[400px] overflow-y-auto">
              {students.filter(s => !selectedInstance.studentIds.includes(s.id)).map((student) => (
                <button
                  key={student.id}
                  onClick={() => handleAssignStudent(student.id)}
                  className="w-full p-4 rounded-md border border-slate-200 text-left transition-all flex items-center justify-between group hover:border-teal-500 hover:bg-teal-50/30"
                >
                  <div>
                    <p className="font-bold text-slate-900">{student.name}</p>
                    <p className="text-xs text-slate-500">{student.id} • {student.grade}</p>
                  </div>
                  <Plus className="text-slate-300 group-hover:text-teal-500" size={20} />
                </button>
              ))}
              {students.filter(s => !selectedInstance.studentIds.includes(s.id)).length === 0 && (
                <p className="text-center text-slate-500 py-8">All students are already assigned to this instance.</p>
              )}
            </div>
            <div className="p-6 bg-slate-50 flex justify-end">
              <button 
                onClick={() => setShowAssignStudentModal(false)}
                className="px-6 py-2 text-sm font-bold text-slate-600 hover:text-slate-900 transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
