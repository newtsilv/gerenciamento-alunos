import type ExcelJS from "exceljs";
import { FOLLOWUP_STATUS, type FollowupStatus } from "@/lib/domain/constants";
import { average, delta } from "@/lib/domain/scores";
import { formatDate, todayISO } from "@/lib/domain/dates";
import { addNote, addTable, newSheet, newWorkbook, type Column, type Tone } from "./excel";
import { NOT_EVALUATED, SITUATION_OPTIONS, criteriaFor, criterionLabel, hasStudentContent, round1, situationLabel, situationTone } from "./daily";
import type { ReportData, ReportStudentEval } from "./data";

const TOP_N = 10;
const FEW_EVALS = "Poucas avaliações";

export type StudentSummary = {
  id: string;
  name: string;
  team: string;
  /** média das médias de cada acompanhamento (cada dia pesa igual; falta conta como 0) */
  avg: number | null;
  /** acompanhamentos com nota (inclui as faltas, que valem 0) */
  scored: number;
  /** acompanhamentos em que o aluno foi avaliado (presente ou ausente) */
  evaluated: number;
  present: number;
  first: number | null;
  last: number | null;
  evolution: number | null;
  goodCount: number;
  lastStatus: FollowupStatus | null | undefined;
  /** média por critério */
  byCriterion: Record<string, number | null>;
};

/**
 * Consolida todos os acompanhamentos já realizados (até `today`) por aluno.
 * Só entram no ranking alunos com pelo menos metade das avaliações do aluno mais avaliado,
 * para que uma única nota alta não coloque alguém no topo.
 */
export function summarizeStudents(data: ReportData, today = todayISO()) {
  const sessions = data.sessions.filter((s) => s.date <= today);
  const studCrit = criteriaFor(data, sessions, "aluno");
  const teamName = new Map(data.teams.map((t) => [t.id, t.name]));

  const ids = new Set<string>();
  for (const s of sessions) {
    Object.values(s.roster).forEach((list) => list.forEach((id) => ids.add(id)));
    s.evaluations.forEach((e) => e.students.forEach((st) => ids.add(st.student_id)));
  }

  const evalsOf = (sid: string) => {
    const out: ReportStudentEval[] = [];
    for (const s of sessions) {
      for (const e of s.evaluations) {
        const st = e.students.find((x) => x.student_id === sid && hasStudentContent(x));
        if (st) {
          out.push(st);
          break;
        }
      }
    }
    return out;
  };
  const currentTeam = (sid: string) => {
    for (let i = sessions.length - 1; i >= 0; i--) {
      const t = Object.entries(sessions[i].roster).find(([, list]) => list.includes(sid))?.[0];
      if (t) return teamName.get(t) ?? "";
    }
    const any = sessions.flatMap((s) => s.evaluations).find((e) => e.students.some((x) => x.student_id === sid));
    return any ? (teamName.get(any.team_id) ?? "") : "";
  };

  const summaries: StudentSummary[] = [...ids].map((sid) => {
    const evs = evalsOf(sid);
    const present = evs.filter((e) => !e.absent);
    // falta vale 0 no ranking; N/O e dias sem registro continuam fora da conta
    const dayAvgs = evs.map((e) => (e.absent ? 0 : average(studCrit.map((c) => e.scores[c.id])))).filter((v): v is number => v !== null);
    const byCriterion: Record<string, number | null> = {};
    for (const c of studCrit) byCriterion[c.id] = average(evs.map((e) => (e.absent ? 0 : e.scores[c.id])));
    // evolução compara só dias em que o aluno estava presente
    const presentAvgs = present.map((e) => average(studCrit.map((c) => e.scores[c.id]))).filter((v): v is number => v !== null);
    const first = presentAvgs[0] ?? null;
    const last = presentAvgs.length ? presentAvgs[presentAvgs.length - 1] : null;
    return {
      id: sid,
      name: data.students[sid]?.name ?? "—",
      team: currentTeam(sid),
      avg: average(dayAvgs),
      scored: dayAvgs.length,
      evaluated: evs.length,
      present: present.length,
      first,
      last,
      evolution: presentAvgs.length >= 2 ? delta(first, last) : null,
      goodCount: evs.filter((e) => e.followup_status === "evoluindo_bem").length,
      lastStatus: evs.length ? evs[evs.length - 1].followup_status : undefined,
      byCriterion,
    };
  });

  const maxScored = Math.max(0, ...summaries.map((s) => s.scored));
  const minScored = Math.max(1, Math.ceil(maxScored / 2));
  const byRank = (a: StudentSummary, b: StudentSummary) =>
    (b.avg ?? -1) - (a.avg ?? -1) || b.scored - a.scored || b.goodCount - a.goodCount || a.name.localeCompare(b.name, "pt-BR");
  const ranked = summaries.filter((s) => s.avg !== null && s.scored >= minScored).sort(byRank);
  const rest = summaries
    .filter((s) => !ranked.includes(s))
    .sort((a, b) => byRank(a, b));

  return { sessions, studCrit, ranked, rest, minScored };
}

const presence = (s: StudentSummary) => (s.evaluated ? Math.round((s.present / s.evaluated) * 100) : null);
const medal = (i: number) => (i === 0 ? "🥇 1º" : i === 1 ? "🥈 2º" : i === 2 ? "🥉 3º" : `${i + 1}º`);
const positionTone = (v: unknown): Tone => (String(v).startsWith("🥇") || String(v).startsWith("🥈") || String(v).startsWith("🥉") ? "success" : "neutral");

export function buildGeneralWorkbook(data: ReportData, today = todayISO()): ExcelJS.Workbook {
  const wb = newWorkbook();
  const { sessions, studCrit, ranked, rest, minScored } = summarizeStudents(data, today);
  const teamCrit = criteriaFor(data, sessions, "equipe");
  const period = sessions.length ? `De ${formatDate(sessions[0].date)} a ${formatDate(sessions[sessions.length - 1].date)}` : "Sem acompanhamentos registrados";
  const subtitle = [data.challenge.company, period, `${sessions.length} acompanhamento(s)`].filter(Boolean).join(" · ");
  const fmtPct = (v: number | null) => (v === null ? "—" : `${v}%`);
  const rankRuleNote = `Ranking: média das notas individuais de cada acompanhamento (falta conta como 0; N/O fica fora). Evolução compara só dias com presença. Entram alunos com pelo menos ${minScored} acompanhamento(s) com nota — metade do aluno mais avaliado.`;

  const studentCols: Column[] = [
    { header: "Posição", key: "pos", width: 10, kind: "pill", tone: positionTone },
    { header: "Aluno", key: "aluno", width: 34, bold: true },
    { header: "Equipe", key: "equipe", width: 14 },
    { header: "Média geral", key: "media", width: 12, kind: "number", bold: true },
    { header: "Acompanhamentos com nota", key: "notas", width: 16, kind: "center" },
    { header: "Presença", key: "presenca", width: 11, kind: "center" },
    { header: "Evolução (1º → último)", key: "evolucao", width: 16, kind: "delta" },
    { header: "Vezes “Evoluindo bem”", key: "bem", width: 14, kind: "center" },
    { header: "Situação atual", key: "situacao", width: 25, kind: "pill", tone: situationTone, options: SITUATION_OPTIONS },
  ];
  const studentRow = (s: StudentSummary, pos: string) => ({
    pos,
    aluno: s.name,
    equipe: s.team,
    media: s.avg === null ? (s.evaluated ? "N/O" : NOT_EVALUATED) : round1(s.avg),
    notas: s.scored,
    presenca: fmtPct(presence(s)),
    evolucao: s.evolution === null ? "" : round1(s.evolution),
    bem: s.goodCount,
    situacao: s.lastStatus === undefined ? NOT_EVALUATED : situationLabel(s.lastStatus),
  });

  // ---------- Aba 1 — Destaques
  {
    const { ws, next } = newSheet(wb, "Destaques", `Relatório geral — ${data.challenge.name}`, subtitle);
    const allAvgs = ranked.concat(rest).map((s) => s.avg);
    const kpi = addTable(
      ws,
      next,
      "Visão geral",
      [
        { header: "Indicador", key: "k", width: 34 },
        { header: "Total", key: "v", width: 16, kind: "center", bold: true },
      ],
      [
        { k: "Acompanhamentos realizados", v: sessions.length },
        { k: "Alunos com nota", v: ranked.length + rest.filter((s) => s.avg !== null).length },
        { k: "Alunos no ranking", v: ranked.length },
        { k: "Média geral da turma", v: average(allAvgs) === null ? "—" : round1(average(allAvgs)) },
        { k: "Média do top " + Math.min(TOP_N, ranked.length), v: ranked.length ? round1(average(ranked.slice(0, TOP_N).map((s) => s.avg))) : "—" },
      ],
    );

    const top = addTable(
      ws,
      kpi.next,
      `Top ${TOP_N} alunos`,
      studentCols,
      ranked.slice(0, TOP_N).map((s, i) => studentRow(s, medal(i))),
      { emptyText: "Ainda não há notas suficientes para montar o ranking." },
    );

    // maior evolução entre o primeiro e o último acompanhamento com nota
    const evolved = ranked
      .concat(rest)
      .filter((s) => s.evolution !== null && s.evolution > 0)
      .sort((a, b) => b.evolution! - a.evolution! || (b.last ?? 0) - (a.last ?? 0))
      .slice(0, 5);
    const evo = addTable(
      ws,
      top.next,
      "Maiores evoluções",
      [
        { header: "Aluno", key: "aluno", width: 34, bold: true },
        { header: "Equipe", key: "equipe", width: 14 },
        { header: "Primeira média", key: "primeira", width: 12, kind: "number" },
        { header: "Última média", key: "ultima", width: 16, kind: "number" },
        { header: "Evolução", key: "evolucao", width: 11, kind: "delta" },
      ],
      evolved.map((s) => ({ aluno: s.name, equipe: s.team, primeira: round1(s.first), ultima: round1(s.last), evolucao: round1(s.evolution) })),
      { emptyText: "Nenhum aluno com evolução positiva entre o primeiro e o último acompanhamento." },
    );

    // melhores em cada critério individual
    const podium = (cid: string) =>
      ranked
        .filter((s) => s.byCriterion[cid] !== null && s.byCriterion[cid] !== undefined)
        .sort((a, b) => b.byCriterion[cid]! - a.byCriterion[cid]! || (b.avg ?? 0) - (a.avg ?? 0))
        .slice(0, 3)
        .map((s) => `${s.name} (${String(round1(s.byCriterion[cid]!)).replace(".", ",")})`);
    const crit = addTable(
      ws,
      evo.next,
      "Destaques por critério",
      [
        { header: "Critério", key: "criterio", width: 34, bold: true },
        { header: "1º lugar", key: "p1", width: 30, kind: "wrap" },
        { header: "2º lugar", key: "p2", width: 30, kind: "wrap" },
        { header: "3º lugar", key: "p3", width: 30, kind: "wrap" },
      ],
      studCrit.map((c) => {
        const [p1 = "", p2 = "", p3 = ""] = podium(c.id);
        return { criterio: criterionLabel(c), p1, p2, p3 };
      }),
      { emptyText: "Nenhum critério individual avaliado." },
    );
    addNote(ws, crit.next - 1, rankRuleNote);
  }

  // ---------- Aba 2 — Ranking de alunos
  {
    const { ws, next } = newSheet(wb, "Ranking alunos", `Ranking de alunos — ${data.challenge.name}`, subtitle);
    const cols: Column[] = [...studentCols, ...studCrit.map((c): Column => ({ header: criterionLabel(c), key: `c_${c.id}`, width: 13, kind: "number" }))];
    const withCrit = (s: StudentSummary, pos: string) => {
      const row: Record<string, unknown> = studentRow(s, pos);
      for (const c of studCrit) row[`c_${c.id}`] = round1(s.byCriterion[c.id] ?? null);
      return row;
    };
    const rows = [...ranked.map((s, i) => withCrit(s, medal(i))), ...rest.map((s) => withCrit(s, s.avg === null ? "—" : FEW_EVALS))];
    const t = addTable(ws, next, `Classificação · ${ranked.length} aluno(s) no ranking`, cols, rows, { freeze: true, filter: true });
    addNote(ws, t.next - 1, `${rankRuleNote} Alunos fora do ranking aparecem no fim como “${FEW_EVALS}” ou “—” (sem nota).`);
  }

  // ---------- Aba 3 — Ranking de equipes
  {
    const teams = data.teams.filter((t) => t.active || sessions.some((s) => s.evaluations.some((e) => e.team_id === t.id)));
    const best = new Map<string, StudentSummary>();
    for (const s of ranked) if (!best.has(s.team)) best.set(s.team, s);
    const rows = teams
      .map((t) => {
        const avgs = sessions
          .map((s) => s.evaluations.find((e) => e.team_id === t.id))
          .filter((e) => !!e)
          .map((e) => average(teamCrit.map((c) => e!.scores[c.id])))
          .filter((v): v is number => v !== null);
        return {
          equipe: t.name,
          monitor: t.monitorName,
          avg: average(avgs),
          count: avgs.length,
          evolution: avgs.length >= 2 ? avgs[avgs.length - 1] - avgs[0] : null,
          destaque: best.get(t.name),
        };
      })
      .sort((a, b) => (b.avg ?? -1) - (a.avg ?? -1) || b.count - a.count || a.equipe.localeCompare(b.equipe, "pt-BR", { numeric: true }));
    const { ws, next } = newSheet(wb, "Ranking equipes", `Ranking de equipes — ${data.challenge.name}`, subtitle);
    const t = addTable(
      ws,
      next,
      `Classificação · ${teams.length} equipe(s)`,
      [
        { header: "Posição", key: "pos", width: 10, kind: "pill", tone: positionTone },
        { header: "Equipe", key: "equipe", width: 14, bold: true },
        { header: "Monitor", key: "monitor", width: 22, kind: "person" },
        { header: "Média geral", key: "media", width: 12, kind: "number", bold: true },
        { header: "Acompanhamentos com nota", key: "notas", width: 16, kind: "center" },
        { header: "Evolução (1º → último)", key: "evolucao", width: 16, kind: "delta" },
        { header: "Aluno destaque", key: "destaque", width: 34 },
      ],
      rows.map((r, i) => ({
        pos: r.avg === null ? "—" : medal(i),
        equipe: r.equipe,
        monitor: r.monitor,
        media: r.avg === null ? NOT_EVALUATED : round1(r.avg),
        notas: r.count,
        evolucao: r.evolution === null ? "" : round1(r.evolution),
        destaque: r.destaque ? `${r.destaque.name} (${String(round1(r.destaque.avg)).replace(".", ",")})` : "",
      })),
      { freeze: true, filter: true },
    );
    addNote(ws, t.next - 1, `Média da equipe: critérios de equipe em cada acompanhamento · “${FOLLOWUP_STATUS.evoluindo_bem}” e notas são definidos pelos monitores.`);
  }

  return wb;
}
