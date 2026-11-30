"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, X } from "lucide-react";
import { useLocalStore } from "@/features/account-data/context";
import { MAX_CLARIFICATION_ANSWER_LENGTH } from "@/lib/repair-limits";
import { clarifyAnalysis } from "../processing/analysis-workflow";
import { useRepairRequest } from "../use-repair-request";
import { ProblemBriefCard } from "./ProblemBriefCard";
import { RepairIntakeMessage } from "./RepairIntakeMessage";
import { clarificationDraftKey, clearClarificationDraft } from "./clarification-draft";

type DraftAnswers = { version: number; answers: Record<number, string>; index: number };

function readAnswerDraft(key: string, version: number): DraftAnswers | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (saved?.version !== version || !saved.answers || !Number.isInteger(saved.index) || saved.index < 0 || saved.index > 3) return;
    const answers: Record<number, string> = {};
    for (let index = 0; index < 4; index++) {
      const value = saved.answers[index];
      if (typeof value === "string") answers[index] = value.slice(0, MAX_CLARIFICATION_ANSWER_LENGTH);
    }
    return { version, answers, index: saved.index };
  } catch {
    return;
  }
}

export function ClarificationForm({ requestId }: { requestId: string }) {
  const localStore = useLocalStore();
  const router = useRouter();
  const { request: item, sync } = useRepairRequest(requestId);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [questionIndex, setQuestionIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef<AbortController | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const questionRef = useRef<HTMLHeadingElement>(null);
  const questions = item?.analysis?.missing_questions;
  const currentQuestion = questions?.[questionIndex];
  const dialogVisible = Boolean(currentQuestion && item?.status === "collecting_info");
  const draftKey = clarificationDraftKey(localStore.scope, requestId);
  const briefVersion = item?.brief_version ?? 0;
  const questionCount = questions?.length ?? 0;

  useEffect(() => () => inFlight.current?.abort(), []);

  useEffect(() => {
    if (!draftKey || !questionCount) return;
    const saved = readAnswerDraft(draftKey, briefVersion);
    if (!saved) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Restore the in-tab draft after the account record has hydrated.
    setAnswers(saved.answers);
    setQuestionIndex(Math.min(saved.index, questionCount - 1));
  }, [briefVersion, draftKey, questionCount]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !dialogVisible) return;
    dialog.showModal();
    const viewport = window.visualViewport;
    function fitViewport() {
      if (!viewport || !dialog) return;
      const keyboardSpace = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      dialog.style.setProperty("--clarification-height", `${viewport.height}px`);
      dialog.style.setProperty("--clarification-bottom", `${keyboardSpace}px`);
    }
    fitViewport();
    viewport?.addEventListener("resize", fitViewport);
    viewport?.addEventListener("scroll", fitViewport);
    return () => {
      dialog.close();
      viewport?.removeEventListener("resize", fitViewport);
      viewport?.removeEventListener("scroll", fitViewport);
    };
  }, [dialogVisible]);

  useEffect(() => {
    if (dialogVisible) questionRef.current?.focus();
  }, [currentQuestion, dialogVisible]);

  useEffect(() => {
    if (item?.status === "ready") router.replace(`/repair/${requestId}/result`);
    else if (item?.analysis && (!item.analysis.missing_questions.length || item.status !== "collecting_info")) router.replace(`/repair/${requestId}/review`);
  }, [item, requestId, router]);

  if (!item?.analysis || !currentQuestion || !questions) {
    return (
      <main className="brief-shell analysis-review-page">
        <div className="empty-state" role="status">{sync.loading ? "Loading your repair brief…" : sync.error ?? (item?.analysis ? "Opening your brief…" : "Request not found.")}</div>
      </main>
    );
  }

  const { analysis: currentAnalysis, description } = item;
  const currentAnswer = answers[questionIndex] ?? "";

  function saveAnswerDraft(nextAnswers: Record<number, string>, nextIndex: number) {
    if (!draftKey) return;
    try {
      sessionStorage.setItem(draftKey, JSON.stringify({ version: briefVersion, answers: nextAnswers, index: nextIndex } satisfies DraftAnswers));
    } catch {
      // Keep the live form editable even when browser storage is disabled or full.
    }
  }

  function showQuestion(index: number) {
    setQuestionIndex(index);
    saveAnswerDraft(answers, index);
  }

  async function submitAnswers() {
    if (!questions || inFlight.current) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setBusy(true);
    setError("");
    const newAnswers = questions.map((question, index) => ({ question, answer: (answers[index] ?? "").trim() }));

    try {
      const next = await clarifyAnalysis(localStore, requestId, newAnswers, controller.signal);
      if (controller.signal.aborted) return;
      clearClarificationDraft(localStore.scope, requestId);
      if (next.destination === "clarify") {
        setAnswers({});
        setQuestionIndex(0);
      } else router.replace(`/repair/${requestId}/${next.destination}`);
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "We couldn't update the brief.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      inFlight.current = null;
    }
  }

  function continueQuestion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!questions || !currentAnswer.trim() || inFlight.current) return;
    if (questionIndex < questions.length - 1) {
      showQuestion(questionIndex + 1);
      return;
    }
    void submitAnswers();
  }

  function leaveQuestions() {
    inFlight.current?.abort();
    router.push("/requests");
  }

  return (
    <main className="brief-shell analysis-review-page clarification-page">
      <div className="clarification-background" aria-hidden="true">
        <RepairIntakeMessage description={description} />
        <ProblemBriefCard variant="analysis" brief={currentAnalysis.problem_brief} />
      </div>

      <dialog className="clarification-overlay" ref={dialogRef} aria-labelledby="clarification-question" onCancel={(event) => {
        event.preventDefault();
        leaveQuestions();
      }}>
        <form className="clarification-sheet" onSubmit={continueQuestion}>
          <div className="clarification-handle" aria-hidden />
          <div className="clarification-sheet-head">
            <div>
              <p>Help us fill the gap</p>
              <span>Question {questionIndex + 1} of {questions.length}</span>
            </div>
            <div className="clarification-progress" aria-hidden>{questions.map((_, index) => <i className={index <= questionIndex ? "active" : ""} key={index} />)}</div>
            {!busy && <button className="clarification-exit" type="button" onClick={leaveQuestions} aria-label="Back to saved requests"><X aria-hidden size={19} /></button>}
          </div>

          <section className="clarification-question-wrap" key={currentQuestion}>
            <h1 id="clarification-question" tabIndex={-1} ref={questionRef}>{currentQuestion}</h1>
            <p id="clarification-answer-hint">A short answer is enough. Enter “Not sure” if you don’t know.</p>
            <textarea aria-label="Your answer" aria-describedby="clarification-answer-hint" placeholder="Type your answer..." maxLength={MAX_CLARIFICATION_ANSWER_LENGTH} disabled={busy} value={currentAnswer} onChange={(event) => {
              const next = { ...answers, [questionIndex]: event.target.value };
              setAnswers(next);
              saveAnswerDraft(next, questionIndex);
            }} />
            {error && <div className="clarification-error"><p role="alert">{error}</p><button className="secondary-btn" type="button" onClick={() => router.replace(`/repair/${requestId}/review`)}>Review current brief</button></div>}
          </section>

          <div className="clarification-actions">
            {!busy && questionIndex > 0 && <button className="clarification-back" type="button" onClick={() => showQuestion(questionIndex - 1)}><ArrowLeft size={17} /> Back</button>}
            <button className="clarification-continue" type="submit" disabled={!currentAnswer.trim() || busy}>
              {busy ? "Updating..." : questionIndex === questions.length - 1 ? "Update brief" : "Continue"}
              {!busy && <ArrowRight size={17} />}
            </button>
          </div>
        </form>
      </dialog>
    </main>
  );
}
