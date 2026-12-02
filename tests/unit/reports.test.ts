import { describe, expect, it } from "vitest";
import { buildDailyWorkbook, NOT_EVALUATED } from "@/lib/reports/daily";
import { buildWeeklyWorkbook } from "@/lib/reports/weekly";
import { buildGeneralWorkbook, summarizeStudents } from "@/lib/reports/general";
import type { ReportData } from "@/lib/reports/data";

const crit = (id: string, scope: "equipe" | "aluno", position: number) => ({ id, scope, name: `C-${id}`, position, version: 1, is_active: true });

function fixture(): ReportData {
  return {
    challenge: { id: "c1", name: "Desafio", company: "Empresa" },
    teams: [
      { id: "t1", name: "Equipe 01", monitorName: "Ana", active: true },
      { id: "t4", name: "Equipe 04", monitorName: "Bia", active: true },
    ],
    students: { s1: { name: "João", registration: "1" }, s2: { name: "Maria", registration: "2" } },
    criteria: [crit("e1", "equipe", 1), crit("a1", "aluno", 1), crit("a2", "aluno", 2)],
    sessions: [
      {
        id: "d1",
        date: "2026-11-04",
        roster: { t1: ["s1", "s2"] },
        evaluations: [
          {
            id: "te1",
            team_id: "t1",
            status: "concluida",
            monitorName: "Ana",
            developed: "",
            difficulties: "API",
            deliveries_completed: "",
            next_steps: "",
            general_notes: "",
            previous_difficulties_status: null,
            scores: { e1: 4 },
            students: [
              { student_id: "s1", team_id: "t1", absent: false, followup_status: "precisa_atencao", activities: "", deliveries: "", commitments: "", notes: "", difficulty: "Git", guidance: "", scores: { a1: 2, a2: null } },
            ],
          },
        ],
      },
      {
        id: "d2",
        date: "2026-11-06",
        // João foi transferido para a Equipe 04 em 05/11
        roster: { t1: ["s2"], t4: ["s1"] },
        evaluations: [
          {
            id: "te2",
            team_id: "t4",
            status: "concluida",
            monitorName: "Bia",
            developed: "",
            difficulties: "",
            deliveries_completed: "",
            next_steps: "",
            general_notes: "",
            previous_difficulties_status: null,
            scores: { e1: 5 },
            students: [
              { student_id: "s1", team_id: "t4", absent: false, followup_status: "evoluindo_bem", activities: "", deliveries: "", commitments: "", notes: "", difficulty: "Git", guidance: "", scores: { a1: 4, a2: 4 } },
            ],
          },
        ],
      },
    ],
  };
}

function rowsOf(ws: import("exceljs").Worksheet) {
  const out: unknown[][] = [];
  ws.eachRow((r) => out.push((r.values as unknown[]).slice(1)));
  return out;
}

describe("relatório diário", () => {
  const wb = buildDailyWorkbook(fixture(), "2026-11-04");

  it("gera as quatro abas", () => {
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Resumo", "Equipes", "Alunos", "Pendências"]);
  });

  it("aluno sem avaliação aparece como 'Não avaliado', sem nota zero", () => {
    const rows = rowsOf(wb.getWorksheet("Alunos")!);
    const maria = rows.find((r) => r[0] === "Maria")!;
    expect(maria).toContain(NOT_EVALUATED);
    expect(maria).not.toContain(0);
  });

  it("'Não observado' sai como N/O e fica fora da média", () => {
    const rows = rowsOf(wb.getWorksheet("Alunos")!);
    const joao = rows.find((r) => r[0] === "João")!;
    expect(joao).toContain("N/O");
    expect(joao).toContain(2); // média = 2 (somente a1)
  });

  it("lista equipe não avaliada nas pendências", () => {
    const rows = rowsOf(wb.getWorksheet("Pendências")!);
    expect(rows.some((r) => r[0] === "Equipe não avaliada" && r[1] === "Equipe 04")).toBe(true);
  });
});

describe("relatório semanal", () => {
  const wb = buildWeeklyWorkbook(fixture(), { start: "2026-11-02", end: "2026-11-08" }, "2026-11-08");

  it("gera as quatro abas", () => {
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Resumo", "Equipes", "Alunos", "Pendências"]);
  });

  it("consolida evolução individual com transferência e variação", () => {
    const rows = rowsOf(wb.getWorksheet("Alunos")!);
    const joao = rows.find((r) => r[0] === "João")!;
    expect(joao[1]).toBe("Equipe 01 → Equipe 04");
    expect(joao).toContain(2); // variação 2 → 4
  });

  it("diferencia ausência de avaliação de nota baixa", () => {
    const rows = rowsOf(wb.getWorksheet("Equipes")!);
    const e01 = rows.find((r) => r[0] === "Equipe 01")!;
    expect(e01).toContain("Não avaliado");
    expect(e01).toContain("Não comparável");
  });

  it("marca dificuldades recorrentes", () => {
    const rows = rowsOf(wb.getWorksheet("Alunos")!);
    expect(rows.find((r) => r[0] === "João")).toContain("Sim");
  });

  it("ignora dias da semana que ainda não aconteceram", () => {
    const partial = buildWeeklyWorkbook(fixture(), { start: "2026-11-02", end: "2026-11-08" }, "2026-11-05");
    const header = rowsOf(partial.getWorksheet("Equipes")!).find((r) => r[0] === "Equipe")!;
    expect(header.some((h) => String(h).includes("06/11"))).toBe(false);
  });
});

describe("relatório geral", () => {
  const wb = buildGeneralWorkbook(fixture(), "2026-11-08");

  it("gera as abas de destaques e rankings", () => {
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Destaques", "Ranking alunos", "Ranking equipes"]);
  });

  it("ranqueia pela média dos acompanhamentos, sem contar N/O", () => {
    const { ranked } = summarizeStudents(fixture(), "2026-11-08");
    // João: dia 1 = 2 (a2 N/O), dia 2 = 4 → média 3, evolução +2
    expect(ranked.map((s) => s.name)).toEqual(["João"]);
    expect(ranked[0].avg).toBe(3);
    expect(ranked[0].evolution).toBe(2);
    expect(ranked[0].team).toBe("Equipe 04");
  });

  it("aluno sem nota fica fora do ranking e não vira zero", () => {
    const rows = rowsOf(wb.getWorksheet("Ranking alunos")!);
    const maria = rows.find((r) => r[1] === "Maria")!;
    expect(maria[0]).toBe("—");
    expect(maria[3]).toBe(NOT_EVALUATED); // coluna "Média geral"
  });

  it("exige um mínimo de acompanhamentos para entrar no ranking", () => {
    const data = fixture();
    // Maria tira 10 em um único dia: não pode passar na frente de quem tem dois dias de nota
    data.sessions[0].evaluations[0].students.push({ student_id: "s2", team_id: "t1", absent: false, followup_status: null, activities: "", deliveries: "", commitments: "", notes: "", difficulty: "", guidance: "", scores: { a1: 10, a2: 10 } });
    // terceiro dia com nota para João: mínimo passa a ser 2 acompanhamentos
    const d2 = data.sessions[1];
    data.sessions.push({ ...d2, id: "d3", date: "2026-11-11", evaluations: d2.evaluations.map((e) => ({ ...e, id: "te3" })) });
    const { ranked, rest, minScored } = summarizeStudents(data, "2026-11-12");
    expect(minScored).toBe(2);
    expect(ranked.map((s) => s.name)).toEqual(["João"]);
    expect(rest.map((s) => s.name)).toEqual(["Maria"]);
  });

  it("falta conta como 0 na média geral, mas não na evolução", () => {
    const data = fixture();
    const d2 = data.sessions[1];
    data.sessions.push({ ...d2, id: "d3", date: "2026-11-11", evaluations: d2.evaluations.map((e) => ({ ...e, id: "te3", students: e.students.map((st) => ({ ...st, absent: true, scores: {} })) })) });
    const joao = summarizeStudents(data, "2026-11-12").ranked.find((s) => s.name === "João")!;
    // dias: 2, 4, falta (0) → média 2; evolução 2 → 4
    expect(joao.avg).toBe(2);
    expect(joao.scored).toBe(3);
    expect(joao.evolution).toBe(2);
  });

  it("ignora critério desativado nas colunas e na média", () => {
    const data = fixture();
    data.criteria.push({ id: "old", scope: "aluno", name: "Autonomia", position: 9, version: 1, is_active: false });
    data.sessions[0].evaluations[0].students[0].scores = { ...data.sessions[0].evaluations[0].students[0].scores, old: 10 };
    const g = buildGeneralWorkbook(data, "2026-11-08");
    const header = rowsOf(g.getWorksheet("Ranking alunos")!).find((r) => r[1] === "Aluno")!;
    expect(header.some((h) => String(h).includes("Autonomia"))).toBe(false);
    // nota antiga (10) fica fora: dia 1 = 2, dia 2 = 4 → média 3
    expect(summarizeStudents(data, "2026-11-08").ranked[0].avg).toBe(3);
    const daily = buildDailyWorkbook(data, "2026-11-04");
    const dHeader = rowsOf(daily.getWorksheet("Alunos")!).find((r) => r[0] === "Aluno")!;
    expect(dHeader.some((h) => String(h).includes("Autonomia"))).toBe(false);
  });

  it("ignora acompanhamentos futuros", () => {
    const { sessions } = summarizeStudents(fixture(), "2026-11-05");
    expect(sessions.map((s) => s.date)).toEqual(["2026-11-04"]);
  });
});
