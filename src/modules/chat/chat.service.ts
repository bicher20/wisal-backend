import { and, asc, desc, eq, gt, isNull, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { conversations, leads, messages, users } from '../../db/schema.js';
import { sendMail } from '../../shared/email/mailer.js';
import { escape, layout } from '../../shared/email/templates.js';
import { AppError } from '../../shared/utils/AppError.js';
import { env } from '../../config/env.js';
import { audit } from '../audit/audit.service.js';
import { notify } from '../notifications/notifications.service.js';
import { notifyTeam } from '../team-notifications/team-notifications.service.js';

type Conversation = typeof conversations.$inferSelect;

async function getOr404(db: Db, id: string): Promise<Conversation> {
  const [c] = await db.select().from(conversations).where(eq(conversations.id, id));
  if (!c) throw AppError.notFound('Conversation introuvable.');
  return c;
}

/** L'utilisateur n'accède qu'à ses conversations. */
export async function getOwned(db: Db, id: string, userId: string) {
  const c = await getOr404(db, id);
  if (c.userId !== userId) throw AppError.notFound('Conversation introuvable.');
  return c;
}

async function alertTeam(db: Db, c: Conversation, preview: string) {
  if (c.assigneeId) {
    await notify(db, { userId: c.assigneeId, type: 'chat.message', title: `Nouveau message : ${c.subject}`, body: preview.slice(0, 140), link: `/chat/${c.id}` });
  }
  const subject = `Nouveau message — ${c.subject}`;
  const link = `${env.ADMIN_URL}/chat/${c.id}`;
  await notifyTeam(db, 'chat_message', {
    title: subject,
    summary: preview.slice(0, 140),
    link: `/chat/${c.id}`,
    payload: { conversationId: c.id },
    email: { subject, html: layout(subject, `<p>Un utilisateur a écrit à l’équipe Wisal.</p><p><a href="${link}" style="color:#1a1a1a">Répondre</a></p>`), text: `${subject}\n${link}`, tag: 'chat_team' },
  });
}

export async function startConversation(db: Db, userId: string, input: { subject: string; body: string; leadId?: string | undefined }) {
  if (input.leadId) {
    const [l] = await db.select({ requesterId: leads.requesterId }).from(leads).where(eq(leads.id, input.leadId));
    if (!l || l.requesterId !== userId) throw AppError.badRequest('INVALID_LEAD', 'Demande introuvable.');
  }
  const openCount = await db.select({ n: sql<number>`count(*)::int` }).from(conversations).where(and(eq(conversations.userId, userId), eq(conversations.status, 'open')));
  if ((openCount[0]?.n ?? 0) >= 10) throw AppError.tooMany('Trop de conversations ouvertes : poursuivez une conversation existante.');
  // Conversation liée à une demande : attribuée au commercial qui suit la demande
  const assigneeId = input.leadId ? ((await db.select({ a: leads.assigneeId }).from(leads).where(eq(leads.id, input.leadId)))[0]?.a ?? null) : null;
  const c = await db.transaction(async (tx) => {
    const [conv] = await tx.insert(conversations).values({ userId, subject: input.subject, leadId: input.leadId ?? null, assigneeId, staffUnread: 1 }).returning();
    await tx.insert(messages).values({ conversationId: conv!.id, authorId: userId, fromStaff: false, body: input.body });
    return conv!;
  });
  await alertTeam(db, c, input.body);
  return c;
}

export async function postMessage(db: Db, c: Conversation, authorId: string, fromStaff: boolean, body: string) {
  if (c.status === 'closed' && fromStaff) throw AppError.conflict('CLOSED', 'Conversation clôturée.');
  const [m] = await db.transaction(async (tx) => {
    const inserted = await tx.insert(messages).values({ conversationId: c.id, authorId, fromStaff, body }).returning();
    await tx
      .update(conversations)
      .set({
        lastMessageAt: new Date(),
        status: 'open', // un message de l'utilisateur rouvre la conversation
        ...(fromStaff ? { userUnread: sql`${conversations.userUnread} + 1`, staffUnread: 0, assigneeId: c.assigneeId ?? authorId } : { staffUnread: sql`${conversations.staffUnread} + 1` }),
      })
      .where(eq(conversations.id, c.id));
    return inserted;
  });
  if (fromStaff) {
    await notify(db, { userId: c.userId, type: 'chat.reply', title: 'L’équipe Wisal vous a répondu', body: c.subject, link: `/mon-espace/messages/${c.id}` });
    const [u] = await db.select({ email: users.email, firstName: users.firstName }).from(users).where(eq(users.id, c.userId));
    if (u) {
      const subject = `Réponse de l’équipe Wisal — ${c.subject}`;
      const link = `${env.WEB_URL}/mon-espace/messages/${c.id}`;
      await sendMail({ to: u.email, subject, html: layout(subject, `<p>Bonjour ${escape(u.firstName)},</p><p>L’équipe Wisal a répondu à votre message.</p><p><a href="${link}" style="color:#1a1a1a">Lire la réponse</a></p>`), text: `Bonjour ${u.firstName},\nL’équipe Wisal a répondu : ${link}`, tag: 'chat_reply' });
    }
  } else {
    await alertTeam(db, c, body);
  }
  return m!;
}

/** Messages d'une conversation (et remise à zéro des non-lus du côté qui lit). */
export async function readConversation(db: Db, c: Conversation, side: 'user' | 'staff', since?: Date) {
  await db.update(conversations).set(side === 'user' ? { userUnread: 0 } : { staffUnread: 0 }).where(eq(conversations.id, c.id));
  const where: SQL[] = [eq(messages.conversationId, c.id)];
  if (since) where.push(gt(messages.createdAt, since));
  const items = await db.select().from(messages).where(and(...where)).orderBy(asc(messages.createdAt)).limit(500);
  return { conversation: { ...c, ...(side === 'user' ? { userUnread: 0 } : { staffUnread: 0 }) }, messages: items };
}

export async function listForUser(db: Db, userId: string) {
  return db.select().from(conversations).where(eq(conversations.userId, userId)).orderBy(desc(conversations.lastMessageAt));
}

export async function unreadForUser(db: Db, userId: string) {
  const [r] = await db.select({ n: sql<number>`coalesce(sum(${conversations.userUnread}), 0)::int` }).from(conversations).where(eq(conversations.userId, userId));
  return r?.n ?? 0;
}

export async function listForStaff(db: Db, f: { status?: 'open' | 'closed' | undefined; mine?: boolean | undefined; unassigned?: boolean | undefined; unread?: boolean | undefined; limit: number; offset: number }, staffId: string, restrictToAssignee: boolean) {
  const where: SQL[] = [];
  if (f.status) where.push(eq(conversations.status, f.status));
  if (f.mine || restrictToAssignee) where.push(eq(conversations.assigneeId, staffId));
  if (f.unassigned) where.push(isNull(conversations.assigneeId));
  if (f.unread) where.push(gt(conversations.staffUnread, 0));
  return db
    .select({ c: conversations, user: { id: users.id, firstName: users.firstName, lastName: users.lastName, email: users.email, accountType: users.accountType } })
    .from(conversations)
    .innerJoin(users, eq(users.id, conversations.userId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(conversations.lastMessageAt))
    .limit(f.limit)
    .offset(f.offset);
}

export async function assignConversation(db: Db, c: Conversation, assigneeId: string | null, actorId: string) {
  if (assigneeId) {
    const [u] = await db.select({ kind: users.kind }).from(users).where(eq(users.id, assigneeId));
    if (u?.kind !== 'staff') throw AppError.badRequest('INVALID_ASSIGNEE', 'Attribuez la conversation à un membre de l’équipe Wisal.');
  }
  await db.update(conversations).set({ assigneeId }).where(eq(conversations.id, c.id));
  await audit(db, { actorId, action: 'chat.assigned', targetType: 'conversation', targetId: c.id, meta: { assigneeId } });
}

export async function closeConversation(db: Db, c: Conversation, actorId: string) {
  await db.update(conversations).set({ status: 'closed' }).where(eq(conversations.id, c.id));
  await audit(db, { actorId, action: 'chat.closed', targetType: 'conversation', targetId: c.id });
}

export { getOr404 };
