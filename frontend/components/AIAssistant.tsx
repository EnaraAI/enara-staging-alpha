import { askDataAssistant, createTutorSession, lmsNewTabTarget, sendTutorMessage, type TutorPanelContext } from '../services/apiService';
import { MicProblemNotice, useMicGate } from './MicCheck';
import { classifySpeechRecognitionError, isInFrame } from '../services/micCheck';
import { toast } from '../services/toastService';
import React, { useState, useRef, useEffect } from 'react';
import { 
  Bot, 
  Send, 
  X, 
  Minimize2, 
  Maximize2, 
  Sparkles, 
  TrendingUp, 
  AlertCircle, 
  Lightbulb,
  MessageSquare,
  Mic,
  MicOff,
  History,
  Calendar,
  Search,
  ChevronDown,
  Zap,
  ArrowRight,
  ExternalLink,
  BookOpen
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { TutorThinking, TutorSuggestions, TutorReactionBadge, asTutorReaction, langOf } from './tutor/TutorMotion';
import { Student, Assessment } from '../types';

import { MessageContent } from './MessageContent';
import { useUiDesign } from '../services/useUiDesign';
import { fmtDate, formatWhen } from '../services/uiFormat';

interface AIAssistantProps {
  students: Student[];
  assessments: Assessment[];
  role?: 'student' | 'admin' | 'enara-admin';
  isOpen?: boolean;
  onToggle?: (open: boolean) => void;
  externalMessage?: string | null;
  // Continue in this tutor session (e.g. a focused practice session for one objective).
  externalSessionId?: string | null;
  onNavigate?: (page: string) => void;
  onStartAssessment?: (id: string) => void;
  /** panelContext: the course (or LMS class) and lesson the student is on; a new tutor session starts when it changes. */
  panelContext?: TutorPanelContext | null;
}

// "2026-12-12" -> "Dec 12" (the year only when it is not this year).
export function friendlyDue(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!m) return date;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString('en-US', sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}

export const AIAssistant: React.FC<AIAssistantProps> = ({  
  students, 
  assessments, 
  role = 'admin', 
  isOpen: externalIsOpen, 
  onToggle,
  externalMessage,
  externalSessionId,
  onNavigate,
  onStartAssessment,
  panelContext
}) => {
  const [internalIsOpen, setInternalIsOpen] = useState(false);
  const isOpen = externalIsOpen !== undefined ? externalIsOpen : internalIsOpen;
  
  const setIsOpen = (val: boolean) => {
    if (onToggle) onToggle(val);
    else setInternalIsOpen(val);
  };

  const isStudent = role === 'student';
  // The Spark design: a light panel in the page's own colours (classic keeps its dark header).
  const spark = useUiDesign() === 'spark';
  // Calm Sheet panel (Mohamed's pick "A · Calm Sheet", Dec 18): every student gets it, in both themes.
  const calm = isStudent;

  const [isMinimized, setIsMinimized] = useState(false);
  const [activeTab, setActiveTab] = useState<'chat' | 'history'>('chat');
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<{ role: 'user' | 'ai'; text: string; timestamp: Date; topic?: string; citations?: { n: number; fileName: string; page: number | null }[]; reaction?: string }[]>([]);
  // Calm chat: the tutor reply that just arrived (its words fade in once); the timestamp object names it.
  const [freshReply, setFreshReply] = useState<Date | null>(null);

  useEffect(() => {
    if (isOpen) {
      if (isStudent) {
        // Assessments come from GET /api/me/assessments (loaded in App).
        const list = assessments && assessments.length > 0 ? assessments : [];
        const pending = list.filter(a => a && a.status !== 'completed');
        const getDiffScore = (d?: string) => d === 'Hard' ? 3 : d === 'Medium' ? 2 : 1;
        const sorted = [...pending].sort((a, b) => {
          const dateComp = (a.dueDate || '').localeCompare(b.dueDate || '');
          if (dateComp !== 0) return dateComp;
          return getDiffScore(b.difficulty) - getDiffScore(a.difficulty);
        });

        // The welcome is shown to the student only (it is not sent to the tutor): plain words, no internal labels.
        let toDoText: string;
        if (sorted.length === 0) {
          toDoText = `${spark ? 'Hello!' : 'Hello! 👋'} I'm your Enara AI Tutor. You have no assessments waiting. What would you like to review or practise today?\n\n[Open my courses](#navigate:courses)`;
        } else {
          toDoText = `${spark ? 'Hello!' : 'Hello! 👋'} I'm your Enara AI Tutor. Here is what is coming up, soonest first:\n\n`;
          sorted.slice(0, 5).forEach((item, index) => {
            const due = item.dueDate ? ` · due **${friendlyDue(item.dueDate)}**` : '';
            toDoText += `${index + 1}. **${item.title}** (${item.subject})${due}\n   [Start ${item.title}](#assessment:${item.id})\n`;
          });
          if (sorted.length > 5) toDoText += `\n…and ${sorted.length - 5} more.\n`;
          toDoText += `\nWhere would you like to start?\n\n[See all assessments](#navigate:assessments)  [Open my courses](#navigate:courses)`;
        }

        setMessages(prev => {
          if (prev.length === 0) {
            return [{
              role: 'ai',
              text: toDoText,
              timestamp: new Date(),
              topic: 'Coming up'
            }];
          }
          return prev;
        });
      } else if (messages.length === 0) {
        setMessages([{
          role: 'ai',
          text: "Hello! I'm your Enara Data Assistant. Ask me about your school's students, courses, scores or who needs attention. I answer from your school's live data.",
          timestamp: new Date(),
          topic: 'General'
        }]);
      }
    }
  }, [isOpen, isStudent, assessments]);

  useEffect(() => {
    const handleOpenAIAssistant = (event: any) => {
      const { message } = event.detail;
      setIsOpen(true);
      if (message) {
        handleExternalMessage(message);
      }
    };

    window.addEventListener('open-ai-assistant', handleOpenAIAssistant);
    return () => window.removeEventListener('open-ai-assistant', handleOpenAIAssistant);
  }, []);

  const processedExternalRef = useRef<string | null>(null);
  // Students chat through their backend tutor session (/api/me/tutor/sessions).
  const tutorSessionIdRef = useRef<string | null>(null);
  // panelContext: what this chat is on ("Math · Fractions"), from the page or the server; general = the student chose an ordinary chat.
  const [contextLabel, setContextLabel] = useState<{ courseTitle: string; lessonTitle?: string } | null>(null);
  const [general, setGeneral] = useState(false);
  const contextKey = panelContext ? `${panelContext.courseId}|${panelContext.lessonId ?? ''}` : '';
  const contextKeyRef = useRef(contextKey);
  useEffect(() => {
    if (contextKeyRef.current === contextKey) return;
    contextKeyRef.current = contextKey;
    // Another course or lesson: the next message starts a session there (an assessment-review session passed in stays).
    if (!externalSessionId) tutorSessionIdRef.current = null;
    setGeneral(false);
    setContextLabel(null);
  }, [contextKey]);
  const activeContext = isStudent && !general ? panelContext ?? null : null;
  const shownLabel = activeContext ? (contextLabel ?? (activeContext.courseTitle ? { courseTitle: activeContext.courseTitle, lessonTitle: activeContext.lessonTitle } : null)) : null;
  const chooseGeneral = () => {
    setGeneral(true);
    setContextLabel(null);
    if (!externalSessionId) tutorSessionIdRef.current = null;
  };


  useEffect(() => {
    if (externalSessionId && tutorSessionIdRef.current !== externalSessionId) {
      tutorSessionIdRef.current = externalSessionId;
      setMessages([]);
    }
    if (externalMessage && externalMessage !== processedExternalRef.current) {
      processedExternalRef.current = externalMessage;
      handleExternalMessage(externalMessage);
    }
  }, [externalMessage, externalSessionId]);

  const handleExternalMessage = async (text: string) => {
    if (!text.trim()) return;
    setMessages(prev => [...prev, { role: 'user', text, timestamp: new Date(), topic: 'Assessment Review' }]);
    setIsLoading(true);
    // Trigger AI response logic here (reusing handleSend logic but without clearing input)
    await getAIResponse(text);
  };


  const getStudentTutorResponse = async (userMessage: string) => {
    try {
      if (!tutorSessionIdRef.current) {
        const session: any = await createTutorSession(undefined, undefined, 'AI Tutor chat', activeContext);
        tutorSessionIdRef.current = session.id as string;
        if (session?.panelContext?.courseTitle) setContextLabel(session.panelContext);
      }
      const result: any = await sendTutorMessage(tutorSessionIdRef.current!, userMessage);
      const reply = result.assistantMessage;
      const stamp = reply?.timestamp ? new Date(reply.timestamp) : new Date();
      setFreshReply(stamp);
      setMessages(prev => [...prev, {
        role: 'ai',
        text: reply?.text || "I'm sorry, I couldn't process that request right now.",
        timestamp: stamp,
        topic: 'General',
        citations: reply?.meta?.citations,
        ...(asTutorReaction(reply?.meta?.reaction) ? { reaction: reply.meta.reaction } : {}),
      }]);
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : 'The tutor is unavailable right now.';
      toast.error('AI Tutor error', message);
      setMessages(prev => [...prev, { role: 'ai', text: `Sorry, I couldn't reach the tutor: ${message}`, timestamp: new Date(), topic: 'General' }]);
    } finally {
      setIsLoading(false);
    }
  };

  const getAIResponse = async (userMessage: string) => {
    if (isStudent) return getStudentTutorResponse(userMessage);
    // Staff ask the backend data assistant, which reads their own school's
    // data server-side. No AI provider keys live in the browser.
    try {
      const history = messages.slice(-6).map(m => ({ role: m.role === 'ai' ? 'assistant' as const : 'user' as const, content: m.text }));
      const result = await askDataAssistant(userMessage, history);
      setMessages(prev => [...prev, { role: 'ai', text: result.answer, timestamp: new Date(), topic: 'General' }]);
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : 'The assistant is unavailable right now.';
      setMessages(prev => [...prev, { role: 'ai', text: `Sorry, I couldn't reach the assistant: ${message}`, timestamp: new Date(), topic: 'General' }]);
    } finally {
      setIsLoading(false);
    }
  };

  const [isLoading, setIsLoading] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [dateFilter, setDateFilter] = useState('All Time');
  const [topicFilter, setTopicFilter] = useState('All Topics');
  const [historySearch, setHistorySearch] = useState('');
  // History tab: the questions asked in this chat, narrowed by the search box, the date and the topic.
  const userMessages = messages.filter((m) => m.role === 'user');
  const historyTopics = Array.from(new Set(userMessages.map((m) => m.topic).filter(Boolean))) as string[];
  const historyItems = userMessages.filter((m) => {
    const q = historySearch.trim().toLowerCase();
    if (q && !String(m.text ?? '').toLowerCase().includes(q)) return false;
    if (topicFilter !== 'All Topics' && m.topic !== topicFilter) return false;
    if (dateFilter !== 'All Time' && m.timestamp) {
      const start = new Date(); start.setHours(0, 0, 0, 0);
      const t = m.timestamp.getTime();
      if (dateFilter === 'Today' && t < start.getTime()) return false;
      if (dateFilter === 'Yesterday' && (t >= start.getTime() || t < start.getTime() - 86400000)) return false;
      if (dateFilter === 'Last 7 Days' && t < start.getTime() - 6 * 86400000) return false;
    }
    return true;
  });
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<any>(null);
  // Mic / new tab: a short mic probe on the first click, before voice input
  // starts; a mic error (the probe's or the speech service's) picks the message.
  const mic = useMicGate('tutor_voice');
  const micRef = useRef(mic);
  micRef.current = mic;
  const micTarget = () => lmsNewTabTarget();

  useEffect(() => {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (SpeechRecognition) {
      recognitionRef.current = new SpeechRecognition();
      recognitionRef.current.continuous = false;
      recognitionRef.current.interimResults = false;
      recognitionRef.current.lang = 'en-US';

      recognitionRef.current.onresult = (event: any) => {
        const transcript = event.results[0][0].transcript;
        setInput(prev => prev + (prev ? ' ' : '') + transcript);
        setIsListening(false);
      };

      recognitionRef.current.onerror = (event: any) => {
        console.error('Speech recognition error:', event.error);
        setIsListening(false);
        const problem = classifySpeechRecognitionError(String(event.error ?? ''), isInFrame());
        if (problem) micRef.current.fail(problem);
      };

      recognitionRef.current.onend = () => {
        setIsListening(false);
      };
    }
  }, []);

  const toggleListening = async () => {
    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
    } else {
      if (!recognitionRef.current) return;
      // The probe runs before voice input starts (once it worked, later clicks skip it).
      if ((await mic.check()) !== 'ok') return;
      try {
        recognitionRef.current?.start();
        setIsListening(true);
      } catch (error) {
        console.error('Speech recognition start error:', error);
      }
    }
  };

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const handleSend = async (picked?: string) => {
    const userMessage = (typeof picked === 'string' ? picked : input).trim();
    if (!userMessage || isLoading) return;
    if (typeof picked !== 'string') setInput('');
    setMessages(prev => [...prev, { role: 'user', text: userMessage, timestamp: new Date(), topic: 'General' }]);
    setIsLoading(true);
    await getAIResponse(userMessage);
  };

  // Students get no quick-action bar (Mohamed, Dec 18): the tutor's own suggestion chips sit under each reply.
  const quickActions = isStudent ? [] : [
    { icon: <TrendingUp size={14} />, text: "Compare engagement patterns", prompt: "Analyze student engagement patterns. Look at streaks, study time, and time-to-understanding (TTU) to identify who is most engaged and who might be burning out or losing momentum." },
    { icon: <AlertCircle size={14} />, text: "Who is at risk?", prompt: "Identify all students currently 'at risk' and suggest immediate interventions for each based on their subject scores." },
    { icon: <Lightbulb size={14} />, text: "Improvement ideas", prompt: "Based on the student progress data, what are 3 data-driven strategies we can implement this week to boost engagement?" },
  ];

  return (
    <AnimatePresence>
      {isOpen ? (
        <motion.div
          initial={{ x: 400, opacity: 0 }}
          animate={{ x: 0, opacity: 1 }}
          exit={{ x: 400, opacity: 0 }}
          className={`fixed inset-0 lg:relative lg:inset-auto w-full lg:w-[400px] h-full bg-white border-l border-slate-200 flex flex-col overflow-hidden z-50 shadow-2xl lg:shadow-none${calm ? ' tm-sheet' : spark ? ' sp-tutor' : ''}`}
          data-testid="tutor-panel"
        >
          {/* Header */}
          {calm ? (
            <div className="tm-sheet-head shrink-0">
              <div className="tm-sheet-top">
                <div className="tm-sheet-mark" data-thinking={isLoading ? 'true' : 'false'} aria-hidden="true">
                  <span className="tm-sheet-halo" />
                  <Sparkles size={17} />
                </div>
                <div className="min-w-0 flex-1">
                  <h3>ENARA Tutor</h3>
                  <p aria-live="polite">{isLoading ? <span className="tm-shimmer">Thinking…</span> : 'Ask about your lessons and homework'}</p>
                </div>
                <button type="button" className="tm-sheet-icon" onClick={() => setIsOpen(false)} aria-label="Close"><X size={18} /></button>
              </div>
              {shownLabel && (
                <div className="tm-sheet-context" data-testid="tutor-panel-context">
                  <BookOpen size={13} aria-hidden="true" />
                  <span className="tm-sheet-context-text">{shownLabel.courseTitle}{shownLabel.lessonTitle ? ` · ${shownLabel.lessonTitle}` : ''}</span>
                  <button type="button" onClick={chooseGeneral} aria-label="Chat about anything instead">General</button>
                </div>
              )}
              <div className="tm-sheet-seg" role="tablist" data-tab={activeTab} data-testid="tutor-panel-tabs">
                <span className="tm-sheet-knob" aria-hidden="true" />
                <button type="button" role="tab" aria-selected={activeTab === 'chat'} onClick={() => setActiveTab('chat')}>Chat</button>
                <button type="button" role="tab" aria-selected={activeTab === 'history'} onClick={() => setActiveTab('history')}>History</button>
              </div>
            </div>
          ) : spark ? (
            <div className="sp-tutor-head shrink-0">
              <div className="sp-tutor-top">
                <div className="sp-tutor-mark" aria-hidden="true"><Sparkles size={18} /></div>
                <div className="min-w-0 flex-1">
                  <h3>{isStudent ? 'Tutor' : 'Data assistant'}</h3>
                  <p>{isStudent ? 'Ask about your lessons and homework' : 'Questions about your school’s numbers'}</p>
                </div>
                <button type="button" className="sp-icon-btn" onClick={() => setIsOpen(false)} aria-label="Close"><X size={18} /></button>
              </div>
              <div className="sp-tutor-tabs" role="tablist">
                <button type="button" role="tab" aria-selected={activeTab === 'chat'} onClick={() => setActiveTab('chat')}>Chat</button>
                <button type="button" role="tab" aria-selected={activeTab === 'history'} onClick={() => setActiveTab('history')}>History</button>
              </div>
            </div>
          ) : (
          <div className="bg-slate-900 text-white shrink-0">
            <div className="p-6 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-teal-500 flex items-center justify-center shadow-lg shadow-teal-500/20">
                  <Bot size={24} />
                </div>
                <div>
                  <h3 className="font-bold text-sm">{isStudent ? 'Enara AI Tutor' : 'Enara Data Agent'}</h3>
                  <div className="flex items-center gap-1.5">
                    <div className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">{isStudent ? 'Ready to help' : 'Analyzing Live Data'}</span>
                  </div>
                </div>
              </div>
              <button 
                onClick={() => setIsOpen(false)}
                className="p-2 hover:bg-white/10 rounded-lg transition-colors"
              >
                <X size={18} />
              </button>
            </div>
            
            {/* Tabs */}
            <div className="flex px-6 border-t border-white/5">
              <button 
                onClick={() => setActiveTab('chat')}
                className={`px-4 py-3 text-xs font-bold transition-all border-b-2 ${activeTab === 'chat' ? 'border-teal-500 text-white' : 'border-transparent text-slate-400 hover:text-slate-200'}`}
              >
                Live Chat
              </button>
              <button 
                onClick={() => setActiveTab('history')}
                className={`px-4 py-3 text-xs font-bold transition-all border-b-2 ${activeTab === 'history' ? 'border-teal-500 text-white' : 'border-transparent text-slate-400 hover:text-slate-200'}`}
              >
                History
              </button>
            </div>
          </div>
          )}

          {activeTab === 'chat' ? (
            <>
              {/* Messages */}
              <div className={calm ? 'tm-sheet-msgs flex-1 overflow-y-auto' : spark ? 'sp-tutor-msgs flex-1 overflow-y-auto' : 'flex-1 overflow-y-auto p-6 space-y-6 bg-slate-50/50'}>
                {messages.map((msg, i) => {
                  // The tutor's reaction to this learner message rides on the reply that follows it.
                  const reaction = msg.role === 'user' && messages[i + 1]?.role === 'ai' ? asTutorReaction(messages[i + 1].reaction) : undefined;
                  return (
                  <div key={`chat-msg-${i}-${msg.timestamp?.getTime() || i}`} className={`tm-enter flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                    <div data-testid={msg.role === 'ai' ? 'tutor-reply' : undefined} data-rx={reaction ? 'true' : undefined} className={`tm-rx-host ${calm ? `tm-sheet-bubble ${msg.role === 'user' ? 'me' : 'ai'}` : spark ? `sp-tutor-bubble ${msg.role === 'user' ? 'me' : 'ai'}` : `max-w-[85%] p-4 rounded-2xl text-sm leading-relaxed ${
                      msg.role === 'user' 
                        ? 'bg-slate-900 text-white rounded-tr-none shadow-lg' 
                        : 'bg-white text-slate-700 border border-slate-100 rounded-tl-none shadow-sm'
                    }`}`}>
                      {msg.role === 'user' ? (
                        <div>{msg.text}</div>
                      ) : (
                        <MessageContent 
                          text={msg.text} 
                          onNavigate={onNavigate} 
                          onStartAssessment={onStartAssessment} 
                          citations={msg.citations}
                          reveal={msg.timestamp === freshReply && i === messages.length - 1}
                        />
                      )}
                      {msg.role === 'ai' && msg.citations?.length ? (
                        <div className={calm ? 'tm-sheet-sources' : spark ? 'sp-tutor-sources' : 'mt-3 pt-2 border-t border-slate-100 space-y-0.5'}>
                          <div className={calm || spark ? 'h' : 'text-[9px] font-black uppercase tracking-widest text-slate-400'}>Sources from your course</div>
                          {msg.citations.map((c) => (
                            <div key={c.n} className="text-[11px] text-slate-500">
                              [{c.n}] {c.fileName}{c.page ? `, page ${c.page}` : ''}
                            </div>
                          ))}
                        </div>
                      ) : null}
                      <div className={calm ? 'tm-sheet-time' : spark ? 'sp-tutor-time' : `text-[8px] mt-2 font-bold uppercase tracking-widest ${msg.role === 'user' ? 'text-white/40' : 'text-slate-400'}`}>
                        {formatWhen(msg.timestamp, { hour: 'numeric', minute: '2-digit', hour12: true })} • {msg.topic}
                      </div>
                      {reaction && <TutorReactionBadge reaction={reaction} lang={langOf(msg.text)} />}
                    </div>
                  </div>
                  );
                })}
                {isLoading && (
                  <div className="tm-enter flex justify-start">
                    <div className={calm ? 'tm-sheet-bubble ai' : spark ? 'sp-tutor-bubble ai' : 'bg-white p-4 rounded-2xl rounded-tl-none border border-slate-100 shadow-sm'}>
                      <TutorThinking lang={langOf([...messages].reverse().find(m => m.role === 'user')?.text)} label={isStudent ? undefined : 'Analyzing…'} />
                    </div>
                  </div>
                )}
                {isStudent && !isLoading && messages.length > 0 && messages[messages.length - 1].role === 'ai' && messages.some(m => m.role === 'user') && (
                  <TutorSuggestions key={messages.length} lang={langOf(messages[messages.length - 1].text)} onPick={(prompt) => handleSend(prompt)} />
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Quick Actions (staff data assistant only) */}
              {quickActions.length > 0 && (
              <div data-testid="assistant-quick-actions" className={spark ? 'sp-tutor-chips shrink-0 no-scrollbar' : 'px-6 py-4 bg-white border-t border-slate-100 overflow-x-auto flex gap-2 shrink-0 no-scrollbar'}>
                {quickActions.map((action, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setInput(action.prompt)}
                    className={spark ? 'sp-chip' : 'whitespace-nowrap px-3 py-2 rounded-xl bg-slate-50 border border-slate-100 text-[10px] font-bold text-slate-600 hover:bg-teal-50 hover:border-teal-100 hover:text-teal-700 transition-all flex items-center gap-2'}
                  >
                    {action.icon}
                    {action.text}
                  </button>
                ))}
              </div>
              )}

              {/* Input */}
              <div className={calm ? 'tm-sheet-compose shrink-0' : spark ? 'sp-tutor-compose shrink-0' : 'p-6 bg-white border-t border-slate-100 shrink-0'}>
                {mic.problem && <div className="mb-3"><MicProblemNotice problem={mic.problem} feature="tutor_voice" target={micTarget} /></div>}
                <div className="relative">
                  <input
                    type="text"
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyPress={(e) => e.key === 'Enter' && handleSend()}
                    placeholder={calm || (isStudent && spark) ? 'Ask your tutor…' : 'Ask about performance...'}
                    aria-label={isStudent ? 'Message your tutor' : 'Message the data assistant'}
                    data-testid="tutor-input"
                    className={calm ? 'tm-sheet-input' : spark ? 'sp-tutor-input' : 'w-full pl-4 pr-24 py-3 rounded-2xl bg-slate-50 border border-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500/20 transition-all text-sm font-medium'}
                  />
                  <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
                    {recognitionRef.current && (
                      <button 
                        type="button"
                        onClick={toggleListening}
                        aria-label={isListening ? 'Stop listening' : 'Start voice input'}
                        className={calm ? `tm-sheet-mic${isListening ? ' on' : ''}` : spark ? `sp-tutor-mic${isListening ? ' on' : ''}` : `w-8 h-8 rounded-xl flex items-center justify-center transition-all ${
                          isListening 
                            ? 'bg-red-500 text-white animate-pulse' 
                            : 'bg-slate-100 text-slate-400 hover:bg-slate-200 hover:text-slate-600'
                        }`}
                        title={isListening ? "Stop listening" : "Start voice input"}
                      >
                        {isListening ? <MicOff size={16} /> : <Mic size={16} />}
                      </button>
                    )}
                    <button 
                      type="button"
                      onClick={() => handleSend()}
                      disabled={!input.trim() || isLoading}
                      aria-label="Send"
                      className={calm ? 'tm-sheet-send' : spark ? 'sp-tutor-send' : 'w-8 h-8 rounded-xl bg-slate-900 text-white flex items-center justify-center hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed transition-all'}
                    >
                      <Send size={16} />
                    </button>
                  </div>
                </div>
                {!spark && !calm && (
                  <div className="mt-3 flex items-center justify-center gap-2 text-[9px] font-bold text-slate-400 uppercase tracking-widest">
                    <Sparkles size={10} className="text-teal-500" />
                    Powered by Enara Intelligence
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className={`flex-1 flex flex-col${calm ? ' tm-sheet-history' : ' bg-slate-50/50'}`}>
              {/* History Filters */}
              <div className="p-6 bg-white border-b border-slate-100 space-y-4">
                <div className="flex gap-2">
                  <div className="flex-1 relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
                    <input 
                      type="text" 
                      placeholder="Search history..."
                      aria-label="Search history"
                      value={historySearch}
                      onChange={(e) => setHistorySearch(e.target.value)}
                      className="w-full pl-9 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="relative">
                    <Calendar className="absolute left-3 top-1/2 -translate-y-1/2 text-teal-600" size={12} />
                    <select 
                      value={dateFilter}
                      onChange={(e) => setDateFilter(e.target.value)}
                      className="w-full pl-8 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-xl text-[10px] font-bold text-slate-600 outline-none appearance-none"
                    >
                      <option>All Time</option>
                      <option>Today</option>
                      <option>Yesterday</option>
                      <option>Last 7 Days</option>
                    </select>
                    <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" size={12} />
                  </div>
                  <div className="relative">
                    <MessageSquare className="absolute left-3 top-1/2 -translate-y-1/2 text-teal-600" size={12} />
                    <select 
                      value={topicFilter}
                      onChange={(e) => setTopicFilter(e.target.value)}
                      className="w-full pl-8 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-xl text-[10px] font-bold text-slate-600 outline-none appearance-none"
                    >
                      <option>All Topics</option>
                      {historyTopics.map((topic) => <option key={topic}>{topic}</option>)}
                    </select>
                    <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" size={12} />
                  </div>
                </div>
              </div>

              {/* History List */}
              <div className="flex-1 overflow-y-auto p-6 space-y-4">
                {historyItems.map((msg, i) => (
                  <div key={`hist-msg-${i}-${msg.timestamp?.getTime() || i}`} role="button" tabIndex={0} onClick={() => setActiveTab('chat')} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setActiveTab('chat'); } }} className="p-4 bg-white rounded-2xl border border-slate-100 shadow-sm hover:border-teal-200 transition-all cursor-pointer group">
                    <div className="flex justify-between items-start mb-2">
                      <span className="px-2 py-0.5 bg-teal-50 text-teal-600 text-[9px] font-black uppercase tracking-widest rounded-md">
                        {msg.topic}
                      </span>
                      <span className="text-[10px] text-slate-400 font-medium">
                        {fmtDate(msg.timestamp)}
                      </span>
                    </div>
                    <p className="text-xs font-bold text-slate-900 group-hover:text-teal-700 transition-colors line-clamp-2">
                      {msg.text}
                    </p>
                    <div className="mt-3 pt-3 border-t border-slate-50 flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <div className="w-5 h-5 rounded-md bg-slate-100 flex items-center justify-center text-[8px] font-bold text-slate-400">
                          AI
                        </div>
                        <span className="text-[10px] text-slate-400 italic">Response generated</span>
                      </div>
                      <ChevronDown size={14} className="text-slate-300 -rotate-90" />
                    </div>
                  </div>
                ))}
                {historyItems.length === 0 && (
                  <div className="flex flex-col items-center justify-center py-12 text-center">
                    <History size={40} className="text-slate-200 mb-4" />
                    <p className="text-sm font-bold text-slate-400">No chat history found</p>
                    <p className="text-xs text-slate-300 mt-1">Your interactions will appear here.</p>
                  </div>
                )}
              </div>
            </div>
          )}
        </motion.div>
      ) : !isStudent ? (
        <motion.button
          initial={{ scale: 0, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          whileHover={{ scale: 1.05 }}
          whileTap={{ scale: 0.95 }}
          onClick={() => setIsOpen(true)}
          data-tour="assistant"
          aria-label="AI assistant"
          // Smaller and closer to the corner on phones; pages leave room at the bottom (Layout's main) so it never hides content.
          className="fixed bottom-4 right-4 sm:bottom-8 sm:right-8 z-50 w-12 h-12 sm:w-16 sm:h-16 rounded-full bg-slate-900 text-white shadow-2xl flex items-center justify-center group"
        >
          <div className="absolute inset-0 rounded-full bg-teal-500/20 animate-ping group-hover:hidden" />
          <Bot size={28} className="w-6 h-6 sm:w-7 sm:h-7" />
          <div className="absolute -top-2 -right-2 bg-teal-500 text-[10px] font-bold px-2 py-1 rounded-full border-2 border-white">
            LIVE
          </div>
        </motion.button>
      ) : null}
    </AnimatePresence>
  );
};
