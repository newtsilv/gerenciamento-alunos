import { NextResponse, type NextRequest } from "next/server";
import { authorizeReport, xlsxResponse } from "@/lib/reports/http";
import { loadReportData } from "@/lib/reports/data";
import { buildGeneralWorkbook } from "@/lib/reports/general";
import { safeFileName, toBuffer } from "@/lib/reports/excel";
import { todayISO } from "@/lib/domain/dates";

/** Relatório geral do desafio: todos os acompanhamentos até hoje, com ranking de alunos e equipes. */
export async function GET(request: NextRequest) {
  const challengeId = request.nextUrl.searchParams.get("desafio");
  const auth = await authorizeReport(challengeId);
  if ("error" in auth) return auth.error;

  const today = todayISO();
  try {
    const data = await loadReportData(auth.supabase, challengeId!, "2000-01-01", today);
    if (!data) return NextResponse.json({ error: "Desafio não encontrado." }, { status: 404 });
    const buffer = await toBuffer(buildGeneralWorkbook(data, today));
    return xlsxResponse(buffer, `relatorio-geral-${safeFileName(data.challenge.name)}-${today}.xlsx`);
  } catch (e) {
    console.error("relatório geral", e);
    return NextResponse.json({ error: "Falha ao gerar o relatório." }, { status: 500 });
  }
}
