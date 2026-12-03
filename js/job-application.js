import { $, closeSheet, confirmSheet, esc, sheet, toast } from "./utils.js";
import { hasResumePreview, openResumePreview, saveResumeEdits } from "./resume.js";

export function applicationDestination(channel, value) {
  const destination = String(value ?? "").trim();
  if (channel === "whatsapp") {
    const phone = destination.replace(/[\s()-]/g, "");
    return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : "";
  }
  if (channel === "email") {
    return /^[a-z0-9._+%-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(destination) ? destination : "";
  }
  if (channel === "link" && /^https:\/\/[^\s]+$/.test(destination)) {
    try {
      const url = new URL(destination);
      if (url.hostname && !url.username && !url.password) return url.href;
    } catch { /* Show the missing destination state. */ }
  }
  return "";
}

export function jobSkills(job) {
  return Array.isArray(job.skills)
    ? job.skills
    : String(job.skills || "").split(",").map((skill) => skill.trim()).filter(Boolean);
}

function applicationChannel(job) {
  let { channel, destination } = job.application || {};
  if (!channel) {
    channel = "whatsapp";
    destination = String(job.contact || "").trim();
    const digits = destination.replace(/\D/g, "");
    if (/^[\d\s()+-]+$/.test(destination)) {
      destination = destination.startsWith("+") ? `+${digits}`
        : digits.length === 10 ? `+91${digits}` : `+${digits}`;
    }
  }
  return { channel, destination: applicationDestination(channel, destination) };
}

function channelLink(channel, destination, subject, message) {
  if (channel === "whatsapp") {
    return `https://wa.me/${destination.slice(1)}?text=${encodeURIComponent(message)}`;
  }
  if (channel === "email") {
    const address = encodeURIComponent(destination).replace("%40", "@");
    return `mailto:${address}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message)}`;
  }
  return destination;
}

function openPdf(file, download = false) {
  const href = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = href;
  if (download) link.download = file.name;
  else {
    link.target = "_blank";
    link.rel = "noopener";
  }
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

export function openJobApplication(job, member, { openDraft, confirmSent, goToPage, isCurrent, openPractice }) {
  const { channel, destination } = applicationChannel(job);
  const { instructions, resumeRequired } = job.application || {};
  const jobLabel = [job.title, job.company].filter(Boolean).join(" · ");
  let subject = `Application for ${job.title}`;
  let message = `Hello, I’m interested in the ${job.title} role${job.company ? ` at ${job.company}` : ""}. I’d like to apply.\n\nThank you,\n${member.name || ""}`;
  let sent = false;
  let pdf;

  const show = (title, html) => {
    if (!isCurrent()) return;
    sheet(`<div class="job-application"><h3>${title}</h3><p class="job-application-role">${esc(jobLabel)}</p>${html}</div>`);
    $("#sheet").scrollTop = 0;
  };

  function readiness() {
    if (!isCurrent()) return;
    const resumeStatus = pdf ? "PDF selected" : hasResumePreview(member.id) ? "Builder preview ready" : "No résumé ready on this device";
    show("Application readiness", `
      <dl class="job-requirements">
        <dt>Qualification</dt><dd>${esc(job.minQualification || "Not specified")}</dd>
        <dt>Experience</dt><dd>${esc(job.experience || "Not specified")}</dd>
        <dt>Skills</dt><dd>${esc(jobSkills(job).join(", ") || "Not specified")}</dd>
        <dt>Résumé</dt><dd>${resumeStatus}${resumeRequired ? " · Required by recruiter" : ""}</dd>
      </dl>
      <div class="acts">
        <button class="btn sm" id="jaReady">I’m ready</button>
        <button class="btn sm ghost" id="jaPractice">I need practice</button>
        <button class="btn sm ghost" id="jaClose">Back to jobs</button>
      </div>`);
    $("#jaReady").onclick = startDraft;
    $("#jaPractice").onclick = () => {
      closeSheet();
      openPractice(applyFromPractice);
    };
    $("#jaClose").onclick = closeSheet;
  }

  async function applyFromPractice() {
    if (!isCurrent()) return;
    try {
      sent = await openDraft();
      if (!isCurrent() || !$("#page-chat").classList.contains("on") || $("#practicePane").classList.contains("hide")) return;
      goToPage("jobs");
      draft();
    } catch {
      if (isCurrent()) toast("Could not open the draft. Check that the job is still available and try again.");
    }
  }

  async function startDraft(event) {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      sent = await openDraft();
      if (isCurrent() && button.isConnected && $("#scrim").classList.contains("on")) draft();
    } catch {
      if (isCurrent()) toast("Could not open the draft. Try again.");
    } finally {
      button.disabled = false;
    }
  }

  function changeResume() {
    closeSheet();
    const back = $("#resumeApplicationBack");
    back.classList.remove("hide");
    back.onclick = () => {
      back.classList.add("hide");
      back.onclick = null;
      if (isCurrent()) {
        saveResumeEdits(member.id);
        goToPage("jobs");
        draft();
      }
    };
    goToPage("resume");
  }

  function draft() {
    if (!isCurrent()) return;
    const review = hasResumePreview(member.id);
    const channelText = { whatsapp: "Open WhatsApp draft", email: "Open email draft", link: "Open application site" }[channel];
    show("Application draft", `
      <p role="status" id="jaStatus">${sent ? "Application sent · confirmed by you" : "Draft opened"}</p>
      ${instructions ? `<p class="job-instructions"><strong>Recruiter instructions</strong><br>${esc(instructions)}</p>` : ""}
      ${channel === "email" && destination ? `
        <p><strong>To</strong> ${esc(destination)}</p>
        <div class="field"><label for="jaSubject">Subject</label><input id="jaSubject" maxlength="250" value="${esc(subject)}"></div>` : ""}
      ${channel === "whatsapp" && destination ? `<p><strong>WhatsApp</strong> ${esc(destination)}</p>` : ""}
      <div class="field"><label for="jaMessage">Application message</label><textarea id="jaMessage" rows="5" maxlength="3000">${esc(message)}</textarea></div>
      <h4>Résumé ${resumeRequired ? "(required by recruiter)" : "(optional)"}</h4>
      <p>${pdf ? esc(pdf.name) : "No PDF selected. Choose a PDF or save one from the résumé builder."}</p>
      <div class="acts">
        ${review ? '<button class="btn sm ghost" id="jaBuilderPreview">Preview builder résumé / Save as PDF</button>' : ""}
        <button class="btn sm ghost" id="jaEditResume">${review ? "Edit builder résumé" : "Open résumé builder"}</button>
        <button class="btn sm ghost" id="jaChoosePdf">${pdf ? "Change PDF" : "Choose PDF"}</button>
        <input type="file" id="jaPdf" accept="application/pdf,.pdf" hidden>
        ${pdf ? `
          <button class="btn sm ghost" id="jaPreviewPdf">Preview PDF</button>
          <button class="btn sm ghost" id="jaSharePdf">Share PDF</button>
          <button class="btn sm ghost" id="jaDownloadPdf">Download PDF</button>
          <button class="btn sm ghost" id="jaRemovePdf">Remove PDF</button>` : ""}
      </div>
      ${destination ? `
        <p>Attach the PDF manually if needed. Review and send your application in ${channel === "link" ? "the recruiter’s site" : channel === "email" ? "your email app" : "WhatsApp"}.</p>
        <div class="acts">
          <a class="btn sm" id="jaChannel" ${channel === "email" ? "" : 'target="_blank" rel="noopener"'}>${channelText}</a>
          ${sent ? "" : '<button class="btn sm ghost" id="jaSent">I sent my application</button>'}
        </div>` : '<p role="status">No application contact is available for this post. You can still prepare your draft and résumé.</p>'}
      <div class="acts"><button class="btn sm ghost" id="jaBack">Readiness</button><button class="btn sm ghost" id="jaClose">Back to jobs</button></div>`);
    const updateLink = () => {
      subject = $("#jaSubject")?.value ?? subject;
      message = $("#jaMessage").value;
      const link = $("#jaChannel");
      if (link) link.href = channelLink(channel, destination, subject, message);
    };
    $("#jaMessage").oninput = updateLink;
    if ($("#jaSubject")) $("#jaSubject").oninput = updateLink;
    updateLink();

    $("#jaEditResume").onclick = changeResume;
    if (review) $("#jaBuilderPreview").onclick = () => openResumePreview(member.id);
    $("#jaChoosePdf").onclick = () => $("#jaPdf").click();
    $("#jaPdf").onchange = async (e) => {
      const input = e.currentTarget;
      const file = input.files[0];
      if (!file) return;
      const signature = await file.slice(0, 5).text().catch(() => "");
      if (!isCurrent() || !input.isConnected || !$("#scrim").classList.contains("on")) return;
      if (signature !== "%PDF-") {
        input.value = "";
        return toast("Choose a valid PDF file.");
      }
      pdf = new File([file], file.name, { type: "application/pdf" });
      draft();
    };
    if (pdf) {
      $("#jaPreviewPdf").onclick = () => openPdf(pdf);
      $("#jaDownloadPdf").onclick = () => openPdf(pdf, true);
      $("#jaRemovePdf").onclick = () => { pdf = undefined; draft(); };
      $("#jaSharePdf").onclick = async () => {
        const file = pdf;
        try {
          if (navigator.canShare?.({ files: [file] })) {
            await navigator.share({ files: [file], title: "Résumé" });
            return;
          }
        } catch (error) {
          if (error.name === "AbortError") return;
        }
        openPdf(file, true);
        toast("PDF downloaded. Attach it from your downloads.");
      };
    }
    if ($("#jaSent")) {
      $("#jaSent").onclick = () => {
        confirmSheet("Confirm application sent", `Did you send your application for ${job.title}?`, "Yes, I sent it", async () => {
          try {
            await confirmSent();
            sent = true;
          } catch {
            if (isCurrent()) toast("Could not save your confirmation. Try again.");
          }
          if (isCurrent()) draft();
        }, false);
        $("#cNo").onclick = draft;
      };
    }
    $("#jaBack").onclick = readiness;
    $("#jaClose").onclick = closeSheet;
  }

  readiness();
}
