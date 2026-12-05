// Telegram-бот: вход в приложения по номеру Telegram, а для водителей — баланс, вывод денег на карту, история выплат.
//
// Вход: приложение открывает t.me/<бот>?start=login_<id> → «Поделиться номером» (или «Войти как …», если уже входил)
// → бот подтверждает вход (src/auth/telegram-login.ts), приложение получает токены.
// Привязка водителя без приложения: написать боту → «Поделиться номером» → если водитель с таким номером есть, бот привязан.
// Бот подключается в админ-панели (раздел «Telegram-бот»): вебхук и команды настраиваются автоматически.
//
// Сценарий вывода: «Вывести деньги» → сумма → карта (последняя или новая) → подтверждение → выплата.
import { Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DB, InjectDb, RedisService } from '../common/infra';
import { drivers, users } from '../db/schema';
import { TelegramService } from './telegram.service';
import { WithdrawalsService } from './withdrawals.service';
import { encryptCard, decryptCard, maskCard, validCard } from './payout';
import { confirmLogin, getLogin, normalizeTgPhone } from '../auth/telegram-login';

type Lang = 'ru' | 'uz';
const T: Record<string, Record<Lang, string>> = {
  balance: { ru: 'Баланс', uz: 'Balans' },
  withdraw: { ru: 'Вывести деньги', uz: 'Pul yechish' },
  history: { ru: 'История выплат', uz: 'To‘lovlar tarixi' },
  notLinked: {
    ru: 'Чтобы управлять балансом, подтвердите номер телефона водителя — нажмите кнопку «Поделиться номером» ниже.',
    uz: 'Balansni boshqarish uchun haydovchi telefon raqamini tasdiqlang — pastdagi «Raqamni yuborish» tugmasini bosing.',
  },
  shareBtn: { ru: '📱 Поделиться номером', uz: '📱 Raqamni yuborish' },
  loginAsk: {
    ru: 'Вход в SuperTaxi. Нажмите «Поделиться номером» — Telegram передаст номер, привязанный к вашему аккаунту. Код из SMS не нужен.',
    uz: 'SuperTaxi’ga kirish. «Raqamni yuborish» tugmasini bosing — Telegram akkauntingizga bog‘langan raqamni yuboradi. SMS kod kerak emas.',
  },
  loginAs: { ru: 'Войти в SuperTaxi с номером {phone}?', uz: 'SuperTaxi’ga {phone} raqami bilan kirasizmi?' },
  loginYes: { ru: 'Войти как {phone}', uz: '{phone} sifatida kirish' },
  otherNumber: { ru: 'Другой номер', uz: 'Boshqa raqam' },
  loginDone: { ru: '✅ Вход подтверждён. Вернитесь в приложение SuperTaxi.', uz: '✅ Kirish tasdiqlandi. SuperTaxi ilovasiga qayting.' },
  loginExpired: { ru: 'Время на вход истекло. Нажмите «Войти через Telegram» в приложении ещё раз.', uz: 'Kirish vaqti tugadi. Ilovada «Telegram orqali kirish» tugmasini qayta bosing.' },
  notOwn: { ru: 'Отправьте свой номер кнопкой «Поделиться номером» — чужой контакт не подходит.', uz: 'O‘z raqamingizni «Raqamni yuborish» tugmasi orqali yuboring — boshqa kontakt mos emas.' },
  notUz: { ru: 'Поддерживаются номера Узбекистана (+998). Войдите в приложении по SMS-коду.', uz: 'Faqat O‘zbekiston raqamlari (+998). Ilovaga SMS kod orqali kiring.' },
  noDriver: {
    ru: 'Водитель с номером {phone} не найден. Скачайте приложение водителя и заполните анкету — бот привяжется автоматически.',
    uz: '{phone} raqamli haydovchi topilmadi. Haydovchi ilovasini yuklab, anketani to‘ldiring — bot avtomatik bog‘lanadi.',
  },
  linked: { ru: 'Готово! Telegram привязан к аккаунту водителя {name}.', uz: 'Tayyor! Telegram {name} haydovchi akkauntiga bog‘landi.' },
  linkExpired: { ru: 'Ссылка устарела. Получите новую в приложении.', uz: 'Havola eskirgan. Ilovadan yangisini oling.' },
  balanceText: {
    ru: 'Баланс: <b>{balance} сум</b>\nДоступно к выводу: <b>{max} сум</b>\nМинимум: {min} сум, лимит на сегодня: {left} сум',
    uz: 'Balans: <b>{balance} so‘m</b>\nYechish mumkin: <b>{max} so‘m</b>\nMinimum: {min} so‘m, bugungi limit: {left} so‘m',
  },
  askAmount: { ru: 'Введите сумму вывода (до {max} сум):', uz: 'Yechiladigan summani kiriting ({max} so‘mgacha):' },
  nothing: { ru: 'Сейчас нечего выводить: доступно {max} сум (минимум {min}).', uz: 'Hozir yechish uchun mablag‘ yo‘q: {max} so‘m (minimum {min}).' },
  badAmount: { ru: 'Сумма должна быть от {min} до {max} сум. Попробуйте ещё раз:', uz: 'Summa {min} dan {max} so‘mgacha bo‘lishi kerak:' },
  askCard: { ru: 'На какую карту отправить {amount} сум?', uz: '{amount} so‘mni qaysi kartaga yuboramiz?' },
  newCard: { ru: 'Новая карта', uz: 'Yangi karta' },
  enterCard: { ru: 'Введите 16 цифр номера карты Uzcard / Humo:', uz: 'Uzcard / Humo kartasining 16 raqamini kiriting:' },
  badCard: { ru: 'Номер карты некорректен. Проверьте и введите снова:', uz: 'Karta raqami noto‘g‘ri. Qaytadan kiriting:' },
  confirm: { ru: 'Вывести <b>{amount} сум</b> на карту {card}?', uz: '<b>{amount} so‘m</b> {card} kartasiga yechilsinmi?' },
  yes: { ru: 'Подтвердить', uz: 'Tasdiqlash' },
  cancel: { ru: 'Отмена', uz: 'Bekor qilish' },
  cancelled: { ru: 'Отменено.', uz: 'Bekor qilindi.' },
  noHistory: { ru: 'Выплат пока не было.', uz: 'Hali to‘lovlar bo‘lmagan.' },
  menu: { ru: 'Выберите действие:', uz: 'Amalni tanlang:' },
  error: { ru: 'Ошибка: {e}', uz: 'Xatolik: {e}' },
};
const STATUS: Record<string, Record<Lang, string>> = {
  PENDING: { ru: 'ожидает', uz: 'kutilmoqda' }, PROCESSING: { ru: 'в обработке', uz: 'jarayonda' },
  PAID: { ru: 'выплачено', uz: 'to‘langan' }, REJECTED: { ru: 'отклонено', uz: 'rad etilgan' }, FAILED: { ru: 'ошибка', uz: 'xato' },
};
const fmt = (n: number) => n.toLocaleString('ru-RU');

@Injectable()
export class TelegramBotService {
  private log = new Logger('TgBot');
  constructor(@InjectDb() private db: DB, private redis: RedisService, private tg: TelegramService, private wd: WithdrawalsService) {
    tg.onUpdate = (u) => this.handle(u); // обновления из вебхука и из режима опроса
  }

  private t(lang: Lang, key: string, vars: Record<string, string | number> = {}) {
    let s = T[key][lang] ?? T[key].ru;
    for (const [k, v] of Object.entries(vars)) s = s.replace(`{${k}}`, typeof v === 'number' ? fmt(v) : v);
    return s;
  }

  private async driverByChat(chatId: string) {
    const [d] = await this.db.select({ id: drivers.id, name: users.name, lang: users.language }).from(drivers)
      .innerJoin(users, eq(users.id, drivers.userId)).where(eq(drivers.telegramChatId, chatId));
    return d ? { ...d, lang: (d.lang === 'uz' ? 'uz' : 'ru') as Lang } : null;
  }

  private menu(lang: Lang) { return [[T.balance[lang], T.withdraw[lang]], [T.history[lang]]]; }
  private state = {
    get: async (chat: string) => JSON.parse((await this.redis.get(`tg:state:${chat}`)) ?? 'null'),
    set: (chat: string, v: object) => this.redis.set(`tg:state:${chat}`, JSON.stringify(v), 'EX', 900),
    clear: (chat: string) => this.redis.del(`tg:state:${chat}`),
  };

  async handle(update: any) {
    try {
      if (update.callback_query) return await this.onCallback(update.callback_query);
      const m = update.message;
      if (m && ['group', 'supergroup', 'channel'].includes(m.chat?.type)) return; // в группах бот только рассылает
      if (m?.contact) return await this.onContact(String(m.chat.id), m);
      if (m?.text) return await this.onText(String(m.chat.id), m.text.trim(), m);
    } catch (e) {
      this.log.error(`update ${update.update_id}: ${(e as Error).stack}`);
    }
  }

  private langOf(m: any): Lang { return String(m?.from?.language_code ?? '').startsWith('uz') ? 'uz' : 'ru'; }
  private shareKb(L: Lang) { return { keyboard: [[{ text: T.shareBtn[L], request_contact: true }]], oneTime: true }; }
  private pretty(p: string) { return `${p.slice(0, 4)} ${p.slice(4, 6)} ${p.slice(6, 9)} ${p.slice(9, 11)} ${p.slice(11)}`; }

  /** /start login_<id>: подтвердить вход в приложение. */
  private async startLogin(chat: string, loginId: string, m: any) {
    const L = this.langOf(m);
    if (!(await getLogin(this.redis, loginId))) return this.tg.send(chat, this.t(L, 'loginExpired'));
    await this.state.set(chat, { step: 'login', loginId });
    // уже входил с этого Telegram — один тап «Войти как …»
    const [u] = await this.db.select({ phone: users.phone }).from(users).where(eq(users.telegramId, String(m.from.id)));
    if (u) return this.tg.send(chat, this.t(L, 'loginAs', { phone: this.pretty(u.phone) }), { inline: [
      [{ text: this.t(L, 'loginYes', { phone: this.pretty(u.phone) }), callback_data: 'login:yes' }],
      [{ text: T.otherNumber[L], callback_data: 'login:other' }],
    ] });
    return this.tg.send(chat, this.t(L, 'loginAsk'), this.shareKb(L));
  }

  private async finishLogin(chat: string, loginId: string, phone: string, telegramId: string, L: Lang) {
    await this.state.clear(chat);
    const l = await confirmLogin(this.redis, loginId, { phone, telegramId, chat });
    if (!l) return this.tg.send(chat, this.t(L, 'loginExpired'), { removeKeyboard: true });
    const [d] = l.app === 'DRIVER'
      ? await this.db.select({ id: drivers.id }).from(drivers).innerJoin(users, eq(users.id, drivers.userId)).where(eq(users.phone, phone))
      : [];
    if (d) {
      await this.link(chat, d.id);
      return this.tg.send(chat, `${this.t(L, 'loginDone')}

${this.t(L, 'menu')}`, { keyboard: this.menu(L) });
    }
    return this.tg.send(chat, this.t(L, 'loginDone'), { removeKeyboard: true });
  }

  private async link(chat: string, driverId: string) {
    await this.db.update(drivers).set({ telegramChatId: null }).where(eq(drivers.telegramChatId, chat));
    await this.db.update(drivers).set({ telegramChatId: chat }).where(eq(drivers.id, driverId));
  }

  /** Контакт «Поделиться номером»: вход в приложение или привязка водителя к боту. */
  private async onContact(chat: string, m: any) {
    const L = this.langOf(m);
    if (String(m.contact.user_id) !== String(m.from.id)) return this.tg.send(chat, this.t(L, 'notOwn'), this.shareKb(L));
    const phone = normalizeTgPhone(m.contact.phone_number);
    if (!phone) return this.tg.send(chat, this.t(L, 'notUz'), { removeKeyboard: true });
    const tgId = String(m.from.id);
    const st = await this.state.get(chat);
    if (st?.step === 'login') return this.finishLogin(chat, st.loginId, phone, tgId, L);
    // привязка водителя к боту по подтверждённому номеру
    const [u] = await this.db.select({ id: users.id, tg: users.telegramId, driverId: drivers.id, lang: users.language }).from(users)
      .leftJoin(drivers, eq(drivers.userId, users.id)).where(eq(users.phone, phone));
    if (!u?.driverId) return this.tg.send(chat, this.t(L, 'noDriver', { phone: this.pretty(phone) }), { removeKeyboard: true });
    await this.db.update(users).set({ telegramId: null }).where(eq(users.telegramId, tgId));
    await this.db.update(users).set({ telegramId: tgId }).where(eq(users.id, u.id));
    await this.link(chat, u.driverId);
    const DL: Lang = u.lang === 'uz' ? 'uz' : 'ru';
    const d = (await this.driverByChat(chat))!;
    return this.tg.send(chat, this.t(DL, 'linked', { name: d.name ?? '' }), { keyboard: this.menu(DL) });
  }

  private async onText(chat: string, text: string, m?: any) {
    if (text.startsWith('/start')) {
      const code = text.split(' ')[1];
      if (code?.startsWith('login_')) return this.startLogin(chat, code.slice(6), m);
      if (code) {
        const driverId = await this.tg.consumeLink(code, chat);
        if (!driverId) return this.tg.send(chat, this.t('ru', 'linkExpired'));
        const d = (await this.driverByChat(chat))!;
        return this.tg.send(chat, this.t(d.lang, 'linked', { name: d.name ?? '' }), { keyboard: this.menu(d.lang) });
      }
    }
    const d = await this.driverByChat(chat);
    if (!d) return this.tg.send(chat, this.t(this.langOf(m), 'notLinked'), this.shareKb(this.langOf(m)));
    const L = d.lang;

    if (text === T.balance[L] || text === '/balance') {
      await this.state.clear(chat);
      const av = await this.wd.available(d.id);
      return this.tg.send(chat, this.t(L, 'balanceText', { balance: av.balance, max: av.max, min: av.min, left: av.dailyLeft }),
        { keyboard: this.menu(L) });
    }
    if (text === T.withdraw[L] || text === '/withdraw') {
      const av = await this.wd.available(d.id);
      if (av.max < av.min) return this.tg.send(chat, this.t(L, 'nothing', { max: av.max, min: av.min }));
      await this.state.set(chat, { step: 'amount' });
      return this.tg.send(chat, this.t(L, 'askAmount', { max: av.max }), { inline: [[{ text: String(fmt(av.max)), callback_data: `amt:${av.max}` }]] });
    }
    if (text === T.history[L] || text === '/history') {
      const list = await this.wd.list({ driverId: d.id }, 10);
      if (!list.length) return this.tg.send(chat, this.t(L, 'noHistory'));
      return this.tg.send(chat, list.map((w) =>
        `№${w.number} · ${w.createdAt.toLocaleDateString('ru-RU')} · ${fmt(w.amount)} · ${w.cardMasked.slice(-4)} · ${STATUS[w.status][L]}`).join('\n'));
    }

    const st = await this.state.get(chat);
    if (st?.step === 'amount') return this.onAmount(chat, d, Number(text.replace(/\D/g, '')));
    if (st?.step === 'card') {
      const pan = text.replace(/\D/g, '');
      if (!validCard(pan)) return this.tg.send(chat, this.t(L, 'badCard'));
      await this.state.set(chat, { step: 'confirm', amount: st.amount, enc: encryptCard(pan) });
      return this.askConfirm(chat, L, st.amount, maskCard(pan));
    }
    return this.tg.send(chat, this.t(L, 'menu'), { keyboard: this.menu(L) });
  }

  private async onAmount(chat: string, d: { id: string; lang: Lang }, amount: number) {
    const L = d.lang;
    const av = await this.wd.available(d.id);
    if (!amount || amount < av.min || amount > av.max) return this.tg.send(chat, this.t(L, 'badAmount', { min: av.min, max: av.max }));
    const last = await this.wd.lastCard(d.id);
    await this.state.set(chat, { step: 'card', amount });
    const buttons = [[...(last ? [{ text: last.masked, callback_data: 'card:last' }] : []), { text: T.newCard[L], callback_data: 'card:new' }]];
    return this.tg.send(chat, this.t(L, 'askCard', { amount }), { inline: buttons });
  }

  private askConfirm(chat: string, L: Lang, amount: number, card: string) {
    return this.tg.send(chat, this.t(L, 'confirm', { amount, card }),
      { inline: [[{ text: T.yes[L], callback_data: 'wd:yes' }, { text: T.cancel[L], callback_data: 'wd:no' }]] });
  }

  private async onCallback(q: any) {
    const chat = String(q.message.chat.id);
    await this.tg.answerCallback(q.id);
    if (q.data === 'login:yes' || q.data === 'login:other') {
      const L = this.langOf(q);
      const st = await this.state.get(chat);
      if (st?.step !== 'login') return this.tg.send(chat, this.t(L, 'loginExpired'));
      if (q.data === 'login:other') return this.tg.send(chat, this.t(L, 'loginAsk'), this.shareKb(L));
      const [u] = await this.db.select({ phone: users.phone }).from(users).where(eq(users.telegramId, String(q.from.id)));
      if (!u) return this.tg.send(chat, this.t(L, 'loginAsk'), this.shareKb(L));
      return this.finishLogin(chat, st.loginId, u.phone, String(q.from.id), L);
    }
    const d = await this.driverByChat(chat);
    if (!d) return this.tg.send(chat, this.t(this.langOf(q), 'notLinked'), this.shareKb(this.langOf(q)));
    const L = d.lang;
    const st = await this.state.get(chat);
    const data: string = q.data;

    if (data.startsWith('amt:') && st?.step === 'amount') return this.onAmount(chat, d, Number(data.slice(4)));
    if (data === 'card:new' && st?.step === 'card') return this.tg.send(chat, this.t(L, 'enterCard'));
    if (data === 'card:last' && st?.step === 'card') {
      const last = await this.wd.lastCard(d.id);
      if (!last) return this.tg.send(chat, this.t(L, 'enterCard'));
      await this.state.set(chat, { step: 'confirm', amount: st.amount, enc: last.enc });
      return this.askConfirm(chat, L, st.amount, last.masked);
    }
    if (data === 'wd:no') { await this.state.clear(chat); return this.tg.send(chat, this.t(L, 'cancelled'), { keyboard: this.menu(L) }); }
    if (data === 'wd:yes' && st?.step === 'confirm') {
      await this.state.clear(chat);
      try {
        await this.wd.request(d.id, st.amount, { pan: decryptCard(st.enc) }, 'TELEGRAM');
        // итоговое сообщение (принято / выплачено / ошибка) отправит WithdrawalsService
      } catch (e) {
        return this.tg.send(chat, this.t(L, 'error', { e: (e as Error).message }), { keyboard: this.menu(L) });
      }
    }
  }
}
