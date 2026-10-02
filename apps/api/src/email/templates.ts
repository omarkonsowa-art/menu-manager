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
