import { esc } from "./utils.js";
import { practiceRecording } from "./practice-recordings.js";

const translations = (item) => `<span lang="hi">${esc(item.hi)}</span><span lang="en">${esc(item.en)}</span>`;

export function showInterviewPractice(root, { set, kind, job, owner, answers = new Map(), saveAnswer, apply }) {
  let disposed = false;
  let turn = 0;
  let audioUrl = "";
  let recorder;
  let recordTimer;
  let micPending = false;
  let questionIndex = set.questions.findIndex((item) => !hasAnswer(answers.get(item.id)));
  if (questionIndex < 0) questionIndex = 0;

  function hasAnswer(answer) {
    return !!(answer?.text?.trim() || answer?.checks?.length);
  }

  function releaseMedia() {
    window.speechSynthesis?.cancel();
    root.querySelectorAll("audio").forEach((audio) => {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    });
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = "";
    if (recorder && recorder.state !== "inactive") {
      recorder.onstop = null;
      recorder.stop();
      recorder.stream.getTracks().forEach((track) => track.stop());
    }
    recorder = undefined;
    clearTimeout(recordTimer);
  }

  function render() {
    releaseMedia();
    const question = set.questions[questionIndex];
    const currentTurn = ++turn;
    const current = () => !disposed && turn === currentTurn;
    const answer = answers.get(question.id) || { text: "", checks: [] };
    const key = JSON.stringify([owner || "public-demo", job?.id || "demo", kind, set.id, set.revision, question.id]);
    root.innerHTML = `
      <div class="practice-card">
        <h2>Interview Practice</h2>
        <p class="practice-label">${kind === "demo" ? "Free demo · 3 questions" : kind === "opening" ? "Opening-specific practice · Private" : "Role practice · Private"}</p>
        ${job ? `<p id="practiceJob">${esc(job.title)}</p>` : ""}
        <h3 class="practice-bilingual">${translations(set.title)}</h3>
        <p id="practiceProgress" aria-live="polite"></p>
        <h4 class="practice-bilingual">${translations(question.skill)}</h4>
        <p id="practiceQuestion" class="practice-bilingual">${translations(question.prompt)}</p>
        <div class="practice-actions">
          <button type="button" class="btn sm ghost" data-listen="hi">सुनें (हिंदी)</button>
          <button type="button" class="btn sm ghost" data-listen="en">Listen (English)</button>
        </div>
        <audio id="practicePromptAudio" controls preload="none" hidden></audio>
        ${question.training ? `<details><summary>Skill training · कौशल अभ्यास</summary><p class="practice-bilingual">${translations(question.training)}</p></details>` : ""}
        <div class="field"><label for="practiceReply">Text reply · लिखकर जवाब दें</label>
          <textarea id="practiceReply" rows="4" maxlength="3000">${esc(answer.text)}</textarea></div>
        <fieldset><legend>Answer checklist · जवाब की जाँच</legend>
          ${question.checklist.map((item, index) => `<label class="practice-check"><input type="checkbox" data-check="${index}" ${answer.checks.includes(index) ? "checked" : ""}><span class="practice-bilingual">${translations(item)}</span></label>`).join("")}
        </fieldset>
        <div class="practice-actions">
          <button type="button" class="btn sm ghost" id="practiceRecord">Record voice · रिकॉर्ड करें</button>
          <button type="button" class="btn sm ghost" id="practiceRemoveAudio" hidden>Delete recording</button>
        </div>
        <audio id="practiceReplay" controls preload="none" hidden></audio>
        <p class="practice-label">Recordings stay on this device. Maximum 60 seconds per answer.</p>
        <p id="practiceMediaStatus" role="status"></p>
        <div class="practice-actions">
          ${saveAnswer ? '<button class="btn sm" id="practiceSave">Save answer</button>' : ""}
          <button class="btn sm ghost" id="practicePrevious" ${questionIndex === 0 ? "disabled" : ""}>Previous</button>
          <button class="btn sm ghost" id="practiceNext" ${questionIndex + 1 === set.questions.length ? "disabled" : ""}>Next</button>
          ${apply ? '<button class="btn sm" id="practiceApply">Apply to this job</button>' : ""}
        </div>
        <p id="practiceSaveStatus" role="status"></p>
      </div>`;
    const find = (selector) => root.querySelector(selector);
    const mediaStatus = (message) => { if (current()) find("#practiceMediaStatus").textContent = message; };
    const recordButton = find("#practiceRecord");
    const reply = find("#practiceReply");
    let saved = JSON.stringify(answer);
    let saveAttempt = 0;
    let listenAttempt = 0;

    function updateProgress() {
      const completed = set.questions.filter((item) => hasAnswer(answers.get(item.id))).length;
      find("#practiceProgress").textContent = `Question ${questionIndex + 1} of ${set.questions.length} · ${completed} with answers`;
    }

    function save(explicit = false) {
      const value = {
        text: reply.value,
        checks: Array.from(root.querySelectorAll("[data-check]:checked"), (check) => Number(check.dataset.check))
      };
      answers.set(question.id, value);
      updateProgress();
      const serialized = JSON.stringify(value);
      if (!saveAnswer || (!explicit && serialized === saved)) return;
      saved = serialized;
      const attempt = ++saveAttempt;
      find("#practiceSaveStatus").textContent = "Saving…";
      saveAnswer(question.id, value).then(() => {
        if (current() && attempt === saveAttempt) find("#practiceSaveStatus").textContent = "Saved privately";
      }).catch(() => {
        if (current() && attempt === saveAttempt) {
          saved = "";
          find("#practiceSaveStatus").textContent = "Could not sync this answer. Try Save answer again.";
        }
      });
    }

    updateProgress();
    reply.onchange = () => save();
    root.querySelectorAll("[data-check]").forEach((check) => { check.onchange = () => save(); });
    if (saveAnswer) find("#practiceSave").onclick = () => save(true);
    for (const [id, delta] of [["#practicePrevious", -1], ["#practiceNext", 1]]) {
      find(id).onclick = () => { save(); questionIndex += delta; render(); };
    }
    if (apply) {
      find("#practiceApply").onclick = async (event) => {
        const button = event.currentTarget;
        save();
        button.disabled = true;
        try { await apply(); }
        finally { if (current()) button.disabled = false; }
      };
    }

    root.querySelectorAll("[data-listen]").forEach((button) => {
      button.onclick = async () => {
        const { listen: lang } = button.dataset;
        const attempt = ++listenAttempt;
        const audio = find("#practicePromptAudio");
        window.speechSynthesis?.cancel();
        audio.pause();
        if (question.audio?.[lang]) {
          audio.src = question.audio[lang];
          audio.hidden = false;
          try {
            await audio.play();
            if (attempt === listenAttempt) mediaStatus("");
            return;
          } catch { /* Try on-device speech if the audio cannot play. */ }
        }
        if (!current() || attempt !== listenAttempt) return;
        const speech = window.speechSynthesis;
        const voice = speech?.getVoices().find((entry) => entry.localService && entry.lang.toLowerCase().split(/[-_]/)[0] === lang);
        if (!voice) return mediaStatus(lang === "hi" ? "Hindi voice unavailable. You can read and reply in text." : "English voice unavailable. Text practice is still available.");
        const utterance = new SpeechSynthesisUtterance(question.prompt[lang]);
        utterance.voice = voice;
        utterance.lang = voice.lang;
        utterance.onerror = () => mediaStatus("Could not play speech. You can continue in text.");
        speech.speak(utterance);
        mediaStatus("");
      };
    });

    function displayRecording(blob) {
      if (!current()) return;
      const replay = find("#practiceReplay");
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      audioUrl = blob ? URL.createObjectURL(blob) : "";
      if (audioUrl) replay.src = audioUrl;
      else { replay.removeAttribute("src"); replay.load(); }
      replay.hidden = !audioUrl;
      find("#practiceRemoveAudio").hidden = !audioUrl;
    }

    // The public demo offers a temporary replay. Only signed-in sessions save audio on the device.
    if (owner) practiceRecording(key, "get").then(displayRecording).catch(() => {});
    find("#practiceRemoveAudio").onclick = async () => {
      try {
        if (owner) await practiceRecording(key, "delete");
        displayRecording(null);
      } catch { mediaStatus("Could not delete the recording."); }
    };
    recordButton.onclick = async () => {
      if (recorder?.state === "recording") {
        recorder.stop();
        return;
      }
      if (micPending) return;
      micPending = true;
      recordButton.disabled = true;
      let stream;
      try {
        if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error("Recording unavailable");
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (!current()) { stream.getTracks().forEach((track) => track.stop()); return; }
        const capture = new MediaRecorder(stream);
        recorder = capture;
        const chunks = [];
        capture.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
        capture.onstop = async () => {
          clearTimeout(recordTimer);
          stream.getTracks().forEach((track) => track.stop());
          if (recorder === capture) recorder = undefined;
          if (!current()) return;
          recordButton.textContent = "Record voice · रिकॉर्ड करें";
          const blob = new Blob(chunks, { type: capture.mimeType });
          if (!blob.size || blob.size > 8_000_000) return mediaStatus("This recording could not be saved. Try a shorter reply.");
          displayRecording(blob);
          try {
            if (owner) await practiceRecording(key, "put", blob);
            mediaStatus(owner ? "Recording saved on this device." : "Recording ready to replay.");
          } catch { mediaStatus("Replay is available for this session. Device storage could not save it."); }
        };
        capture.onerror = () => {
          clearTimeout(recordTimer);
          stream.getTracks().forEach((track) => track.stop());
          if (recorder === capture) recorder = undefined;
          if (current()) recordButton.textContent = "Record voice · रिकॉर्ड करें";
          mediaStatus("Recording stopped. You can continue in text.");
        };
        capture.start();
        recordTimer = setTimeout(() => { if (capture.state === "recording") capture.stop(); }, 60_000);
        recordButton.textContent = "Stop recording";
        mediaStatus("Recording…");
      } catch {
        stream?.getTracks().forEach((track) => track.stop());
        mediaStatus("Microphone unavailable or denied. You can continue in text.");
      } finally {
        micPending = false;
        if (current()) recordButton.disabled = false;
      }
    };
  }

  render();
  return () => {
    disposed = true;
    releaseMedia();
    root.replaceChildren();
  };
}
