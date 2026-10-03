import type { EmailMessage } from "./mailer";

/** Bilingual (English then Arabic) account emails. Kept plain so they render well in every mail app. */

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function layout(en: string[], ar: string[], link: string, buttonEn: string, buttonAr: string): string {
  const p = (lines: string[]) => lines.map((l) => `<p style="margin:0 0 12px">${escape(l)}</p>`).join("");
  const button = (label: string) =>
    `<p style="margin:16px 0"><a href="${escape(link)}" style="background:#1c1917;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block">${escape(label)}</a></p>`;
  return `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1c1917;max-width:560px;margin:0 auto;padding:24px">
<div lang="en" dir="ltr">${p(en)}${button(buttonEn)}</div>
<hr style="border:none;border-top:1px solid #e7e5e4;margin:24px 0">
<div lang="ar" dir="rtl" style="font-family:'Noto Kufi Arabic',Tahoma,sans-serif">${p(ar)}${button(buttonAr)}</div>
<p style="color:#78716c;font-size:12px;margin-top:24px">${escape(link)}</p>
</body></html>`;
}

export function inviteEmail(opts: { to: string; inviterName: string; organizationName: string; roleNames: string[]; link: string; expiresInDays: number }): EmailMessage {
  const roles = opts.roleNames.join(", ");
  const en = [
    `${opts.inviterName} invited you to manage menus for ${opts.organizationName} as ${roles}.`,
    `Set your password to get started. This link works once and expires in ${opts.expiresInDays} days.`,
  ];
  const ar = [
    `دعاك ${opts.inviterName} لإدارة قوائم ${opts.organizationName} بصلاحية ${roles}.`,
    `اختر كلمة المرور للبدء. يعمل هذا الرابط مرة واحدة وتنتهي صلاحيته خلال ${opts.expiresInDays} أيام.`,
  ];
  return {
    to: opts.to,
    tag: "invite",
    subject: `You're invited to ${opts.organizationName} · دعوة إلى ${opts.organizationName}`,
    text: `${en.join("\n")}\n${opts.link}\n\n${ar.join("\n")}\n${opts.link}`,
    html: layout(en, ar, opts.link, "Set your password", "اختر كلمة المرور"),
  };
}

export function resetEmail(opts: { to: string; link: string; expiresInMinutes: number }): EmailMessage {
  const en = [
    "Someone asked to reset the password for this account.",
    `If it was you, choose a new password. The link works once and expires in ${opts.expiresInMinutes} minutes. If it wasn't you, ignore this email.`,
  ];
  const ar = [
    "طلب أحدهم إعادة تعيين كلمة المرور لهذا الحساب.",
    `إذا كنت أنت، اختر كلمة مرور جديدة. يعمل الرابط مرة واحدة وتنتهي صلاحيته خلال ${opts.expiresInMinutes} دقيقة. إذا لم تكن أنت، تجاهل هذه الرسالة.`,
  ];
  return {
    to: opts.to,
    tag: "reset",
    subject: "Reset your password · إعادة تعيين كلمة المرور",
    text: `${en.join("\n")}\n${opts.link}\n\n${ar.join("\n")}\n${opts.link}`,
    html: layout(en, ar, opts.link, "Choose a new password", "اختر كلمة مرور جديدة"),
  };
}

export function approvalRequestedEmail(opts: { to: string; requesterName: string; branchName: string; changes: string[]; note: string; link: string }): EmailMessage {
  const shown = opts.changes.slice(0, 15);
  const more = opts.changes.length - shown.length;
  const list = [...shown, ...(more > 0 ? [`… and ${more} more`] : [])];
  const en = [`${opts.requesterName} asked you to approve changes to ${opts.branchName} before they go live:`, ...list, ...(opts.note ? [`Note: ${opts.note}`] : [])];
  const ar = [`طلب ${opts.requesterName} موافقتك على تعديلات ${opts.branchName} قبل نشرها:`, ...list, ...(opts.note ? [`ملاحظة: ${opts.note}`] : [])];
  return {
    to: opts.to,
    tag: "approval_requested",
    subject: `Approval needed: ${opts.branchName} · مطلوب موافقة`,
    text: `${en.join("\n")}\n${opts.link}\n\n${ar.join("\n")}\n${opts.link}`,
    html: layout(en, ar, opts.link, "Review changes", "مراجعة التعديلات"),
  };
}

export function approvalDecidedEmail(opts: { to: string; deciderName: string; branchName: string; approved: boolean; reason: string; link: string }): EmailMessage {
  const en = opts.approved
    ? [`${opts.deciderName} approved your changes to ${opts.branchName}. They can be published now.`]
    : [`${opts.deciderName} did not approve your changes to ${opts.branchName}.`, ...(opts.reason ? [`Reason: ${opts.reason}`] : [])];
  const ar = opts.approved
    ? [`وافق ${opts.deciderName} على تعديلاتك في ${opts.branchName}. يمكن نشرها الآن.`]
    : [`لم يوافق ${opts.deciderName} على تعديلاتك في ${opts.branchName}.`, ...(opts.reason ? [`السبب: ${opts.reason}`] : [])];
  return {
    to: opts.to,
    tag: opts.approved ? "approval_approved" : "approval_rejected",
    subject: `${opts.approved ? "Approved" : "Not approved"}: ${opts.branchName} · ${opts.approved ? "تمت الموافقة" : "لم تتم الموافقة"}`,
    text: `${en.join("\n")}\n${opts.link}\n\n${ar.join("\n")}\n${opts.link}`,
    html: layout(en, ar, opts.link, "Open", "فتح"),
  };
}

/**
 * Generic notice for inbox events that have no email of their own (access changes, publications…).
 * The English title and body come from the notification; the Arabic part is a short pointer to the inbox.
 */
export function notificationEmail(opts: { to: string; tag: string; title: string; body: string; link: string }): EmailMessage {
  const en = [opts.title, ...(opts.body ? [opts.body] : [])];
  const ar = ["لديك إشعار جديد في لوحة التحكم. افتحها لمعرفة التفاصيل."];
  return {
    to: opts.to,
    tag: opts.tag,
    subject: opts.title,
    text: `${en.join("\n")}\n${opts.link}\n\n${ar.join("\n")}\n${opts.link}`,
    html: layout(en, ar, opts.link, "Open", "فتح"),
  };
}

/** Tells the person who scheduled a release that it didn't go live, or went live late (PRD section 10). */
export function scheduledReleaseEmail(opts: { to: string; branchName: string; scheduledAt: Date; outcome: "failed" | "late"; reason: string; link: string }): EmailMessage {
  const when = opts.scheduledAt.toLocaleString("en-GB", { timeZone: "Africa/Cairo", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const en =
    opts.outcome === "failed"
      ? [`The menu update you scheduled for ${opts.branchName} at ${when} (Cairo time) did not go live.`, `Reason: ${opts.reason}`]
      : [`The menu update you scheduled for ${opts.branchName} at ${when} (Cairo time) went live late.`, opts.reason];
  const ar =
    opts.outcome === "failed"
      ? [`لم يتم نشر تحديث القائمة الذي جدولته لـ ${opts.branchName} في ${when} (بتوقيت القاهرة).`, `السبب: ${opts.reason}`]
      : [`تم نشر تحديث القائمة الذي جدولته لـ ${opts.branchName} في ${when} (بتوقيت القاهرة) متأخرًا.`, opts.reason];
  return {
    to: opts.to,
    tag: opts.outcome === "failed" ? "scheduled_release_failed" : "scheduled_release_late",
    subject: `${opts.outcome === "failed" ? "Scheduled update didn't go live" : "Scheduled update went live late"}: ${opts.branchName} · ${opts.outcome === "failed" ? "لم يتم النشر" : "نشر متأخر"}`,
    text: `${en.join("\n")}\n${opts.link}\n\n${ar.join("\n")}\n${opts.link}`,
    html: layout(en, ar, opts.link, "Open", "فتح"),
  };
}
