import { swarm } from "./plugin.ts";

export const messages = swarm.messages({
  en: {
    post: "Post note", placeholder: "Share a note (does not wake workers)",
    title: "Swarm board", read: "Read the plan and handoffs", write: "Record swarm activity",
    approve: "Review swarm", start: "Start workers", decline: "Decline", parallel: "Concurrency",
    pending: "Queued", running: "Running", done: "Done", failed: "Failed", blocked: "Blocked", skipped: "Skipped",
    inherited: "Session model", after: "After", activity: "Activity", error: "Could not submit. Try again.",
    access: "Read: read files. Edit: also write files. Shell: also run commands. All can exchange messages. Fork shares prior chat history. Worktrees are not sandboxes.",
    git: "Swarm will run Git via bash to create new worktrees from HEAD. Branches and files are kept for review.",
  },
  de: {
    post: "Notiz senden", placeholder: "Notiz teilen (startet keine Agenten)",
    title: "Swarm-Board", read: "Plan und Übergaben lesen", write: "Swarm-Aktivität erfassen",
    approve: "Swarm prüfen", start: "Agenten starten", decline: "Ablehnen", parallel: "Parallelität",
    pending: "Geplant", running: "Läuft", done: "Fertig", failed: "Fehler", blocked: "Blockiert", skipped: "Übersprungen",
    inherited: "Sitzungsmodell", after: "Nach", activity: "Aktivität", error: "Senden fehlgeschlagen. Erneut versuchen.",
    access: "Read: Dateien lesen. Edit: auch schreiben. Shell: auch Befehle ausführen. Alle können Nachrichten austauschen. Fork teilt den bisherigen Chat. Arbeitsbäume sind keine Sandbox.",
    git: "Swarm erstellt mit Git über Bash neue Arbeitsbäume von HEAD. Zweige und Dateien bleiben zur Prüfung erhalten.",
  },
});
