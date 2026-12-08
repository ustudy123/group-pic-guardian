import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, useMemo, useRef, useEffect } from "react";
import JSZip from "jszip";
import { Download, Loader2, Trash2, Upload, AlertTriangle, ChevronLeft, ChevronRight, CalendarArrowDown, Check } from "lucide-react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { moverFotosDeDia } from "@/lib/fotos-mover.functions";
import { supabase } from "@/integrations/supabase/client";
import { useRoles } from "@/lib/use-roles";
import { ChecklistFotosPainel } from "@/components/checklist-fotos-painel";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export const Route = createFileRoute("/painel/$encarregado/$anoMes/$dia")({
  component: DiaPage,
});

type Foto = {
  id: string;
  caption: string | null;
  storage_url: string | null;
  storage_path: string | null;
  data_envio: string | null;
  remetente_nome: string | null;
  mime_type: string | null;
};

type QueryResult = { encarregadoId: string | null; fotos: Foto[] };

function DiaPage() {
  const { encarregado, anoMes, dia } = Route.useParams();
  const [busca, setBusca] = useState("");
  const [remetenteFiltro, setRemetenteFiltro] = useState<string>("todos");
  const [horaInicio, setHoraInicio] = useState<string>("");
  const [horaFim, setHoraFim] = useState<string>("");
  const [ordem, setOrdem] = useState<"asc" | "desc">("asc");
  const [aberta, setAberta] = useState<Foto | null>(null);
  const dataPasta = `${anoMes}-${dia}`;
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [enviando, setEnviando] = useState(false);
  const [removendoId, setRemovendoId] = useState<string | null>(null);
  const [confirmarExcluir, setConfirmarExcluir] = useState<Foto | null>(null);
  const { isAdmin, isQualidade } = useRoles();
  // Mover fotos para outro dia (pedido de 09/12: fotos do dia anterior
  // mandadas no dia seguinte). Por padrão sugere o dia anterior.
  const podeMover = isAdmin || isQualidade;
  const moverFn = useServerFn(moverFotosDeDia);
  const [selecionando, setSelecionando] = useState(false);
  const [selecionadas, setSelecionadas] = useState<Set<string>>(new Set());
  const [destino, setDestino] = useState(() => {
    const d = new Date(`${anoMes}-${dia}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  });
  const [movendo, setMovendo] = useState(false);

  const { data: result, isLoading } = useQuery({
    queryKey: ["fotos-dia", encarregado, dataPasta],
    queryFn: async (): Promise<QueryResult> => {
      const { data: enc, error: encErr } = await supabase
        .from("encarregados")
        .select("id")
        .eq("nome", encarregado)
        .maybeSingle();
      if (encErr) throw encErr;
      if (!enc) return { encarregadoId: null, fotos: [] };

      const { data, error } = await supabase
        .from("fotos")
        .select("id, caption, storage_url, storage_path, data_envio, remetente_nome, mime_type")
        .eq("encarregado_id", enc.id)
        .eq("data_pasta", dataPasta)
        .order("data_envio", { ascending: true });
      if (error) throw error;
      const fotos: Foto[] = (data ?? []).map((f) => ({
        id: f.id ?? "",
        caption: f.caption,
        storage_url: f.storage_url,
        storage_path: f.storage_path ?? null,
        data_envio: f.data_envio,
        remetente_nome: f.remetente_nome,
        mime_type: f.mime_type,
      }));
      return { encarregadoId: enc.id, fotos };
    },
    staleTime: 60_000,
  });

  const data = result?.fotos;
  const encarregadoId = result?.encarregadoId ?? null;

  async function enviarFotos(files: FileList | null) {
    if (!files || files.length === 0) return;
    if (!encarregadoId) {
      alert("Encarregado não encontrado.");
      return;
    }
    setEnviando(true);
    try {
      const dataEnvioBase = new Date(`${dataPasta}T12:00:00-03:00`).toISOString();
      for (const file of Array.from(files)) {
        const ext = file.name.includes(".") ? file.name.split(".").pop() : "jpg";
        const nomeArquivo = `manual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
        const storagePath = `${encarregadoId}/${dataPasta}/${nomeArquivo}`;

        const { error: upErr } = await supabase.storage
          .from("fotos-obras")
          .upload(storagePath, file, { contentType: file.type, upsert: false });
        if (upErr) throw upErr;

        const { data: signed, error: signErr } = await supabase.storage
          .from("fotos-obras")
          .createSignedUrl(storagePath, 60 * 60 * 24 * 365 * 10); // 10 anos
        if (signErr) throw signErr;

        const { error: insErr } = await supabase.from("fotos").insert({
          encarregado_id: encarregadoId,
          message_id: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
          data_envio: dataEnvioBase,
          data_pasta: dataPasta,
          storage_path: storagePath,
          storage_url: signed.signedUrl,
          mime_type: file.type || "image/jpeg",
          tamanho_bytes: file.size,
          remetente_nome: "Upload manual",
          status: "processada",
        });
        if (insErr) {
          // rollback storage
          await supabase.storage.from("fotos-obras").remove([storagePath]);
          throw insErr;
        }
      }
      await queryClient.invalidateQueries({ queryKey: ["fotos-dia", encarregado, dataPasta] });
      await queryClient.invalidateQueries({ queryKey: ["encarregado-fotos", encarregado] });
    } catch (err) {
      console.error(err);
      alert("Erro ao enviar foto(s): " + (err as Error).message);
    } finally {
      setEnviando(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  const alternarSelecao = (id: string) =>
    setSelecionadas((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  async function moverSelecionadas() {
    if (!encarregadoId || selecionadas.size === 0) return;
    if (!destino || destino === dataPasta) {
      toast.error("Escolha um dia diferente do atual.");
      return;
    }
    setMovendo(true);
    try {
      const r = await moverFn({
        data: { encarregadoId, ids: [...selecionadas], novaData: destino },
      });
      const [a, m, d] = destino.split("-");
      toast.success(`${r.movidas} foto(s) movida(s) para ${d}/${m}/${a}.`);
      setSelecionadas(new Set());
      setSelecionando(false);
      await queryClient.invalidateQueries({ queryKey: ["fotos-dia", encarregado] });
      await queryClient.invalidateQueries({ queryKey: ["encarregado-fotos", encarregado] });
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setMovendo(false);
    }
  }

  async function deletarFoto(foto: Foto) {
    setRemovendoId(foto.id);
    try {
      if (foto.storage_path) {
        await supabase.storage.from("fotos-obras").remove([foto.storage_path]);
      }
      const { error } = await supabase.from("fotos").delete().eq("id", foto.id);
      if (error) throw error;
      setAberta(null);
      await queryClient.invalidateQueries({ queryKey: ["fotos-dia", encarregado, dataPasta] });
      await queryClient.invalidateQueries({ queryKey: ["encarregado-fotos", encarregado] });
    } catch (err) {
      console.error(err);
      alert("Erro ao excluir foto: " + (err as Error).message);
    } finally {
      setRemovendoId(null);
    }
  }


  const remetentes = useMemo(() => {
    const set = new Set<string>();
    data?.forEach((f) => f.remetente_nome && set.add(f.remetente_nome));
    return Array.from(set).sort();
  }, [data]);

  const filtradas = useMemo(() => {
    let arr = data ?? [];
    if (busca.trim()) {
      const q = busca.toLowerCase();
      arr = arr.filter(
        (f) =>
          f.caption?.toLowerCase().includes(q) || f.remetente_nome?.toLowerCase().includes(q)
      );
    }
    if (remetenteFiltro !== "todos") {
      arr = arr.filter((f) => f.remetente_nome === remetenteFiltro);
    }
    if (horaInicio || horaFim) {
      arr = arr.filter((f) => {
        if (!f.data_envio) return false;
        const hora = new Date(f.data_envio).toLocaleTimeString("pt-BR", {
          timeZone: "America/Sao_Paulo",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        });
        if (horaInicio && hora < horaInicio) return false;
        if (horaFim && hora > horaFim) return false;
        return true;
      });
    }
    arr = [...arr].sort((a, b) => {
      const ta = a.data_envio ? new Date(a.data_envio).getTime() : 0;
      const tb = b.data_envio ? new Date(b.data_envio).getTime() : 0;
      return ordem === "asc" ? ta - tb : tb - ta;
    });
    return arr;
  }, [data, busca, remetenteFiltro, horaInicio, horaFim, ordem]);

  // Navegação por teclado com o lightbox aberto: ← → trocam a foto, Esc fecha.
  useEffect(() => {
    if (!aberta) return;
    const onKey = (e: KeyboardEvent) => {
      const idx = filtradas.findIndex((f) => f.id === aberta.id);
      if (e.key === "ArrowLeft" && idx > 0) setAberta(filtradas[idx - 1]);
      else if (e.key === "ArrowRight" && idx >= 0 && idx < filtradas.length - 1)
        setAberta(filtradas[idx + 1]);
      else if (e.key === "Escape") setAberta(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [aberta, filtradas]);

  const mostrarChecklist = isAdmin && Boolean(encarregadoId);

  const tituloData = useMemo(() => {
    const [y, m, d] = dataPasta.split("-");
    return new Date(Number(y), Number(m) - 1, Number(d)).toLocaleDateString("pt-BR", {
      day: "2-digit",
      month: "long",
      year: "numeric",
    });
  }, [dataPasta]);

  const [baixando, setBaixando] = useState(false);
  const [progresso, setProgresso] = useState(0);

  async function baixarZip() {
    if (filtradas.length === 0) return;
    setBaixando(true);
    setProgresso(0);
    try {
      const zip = new JSZip();
      const usados = new Set<string>();
      let i = 0;
      for (const f of filtradas) {
        i++;
        if (!f.storage_url) continue;
        try {
          const res = await fetch(f.storage_url);
          if (!res.ok) continue;
          const blob = await res.blob();
          const ext = (f.mime_type?.split("/")[1] || "jpg").split("+")[0];
          const hora = f.data_envio
            ? new Date(f.data_envio).toLocaleTimeString("pt-BR", {
                timeZone: "America/Sao_Paulo",
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
              }).replace(/:/g, "-")
            : "sem-hora";
          const remet = (f.remetente_nome || "desconhecido").replace(/[^\w\-]+/g, "_");
          let nome = `${String(i).padStart(3, "0")}_${hora}_${remet}.${ext}`;
          while (usados.has(nome)) nome = `${String(i).padStart(3, "0")}_${hora}_${remet}_${Math.random().toString(36).slice(2, 5)}.${ext}`;
          usados.add(nome);
          zip.file(nome, blob);
        } catch (err) {
          console.error("Falha ao baixar foto", f.id, err);
        }
        setProgresso(i);
      }
      const conteudo = await zip.generateAsync({ type: "blob" });
      const url = URL.createObjectURL(conteudo);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${encarregado}_${dataPasta}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } finally {
      setBaixando(false);
      setProgresso(0);
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <Link
          to="/painel/$encarregado"
          params={{ encarregado }}
          className="text-sm text-muted-foreground hover:text-foreground"
        >
          ← {encarregado}
        </Link>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold capitalize">{tituloData}</h1>
            <p className="text-muted-foreground text-sm">{filtradas.length} foto(s)</p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => enviarFotos(e.target.files)}
            />
            {podeMover && (
              <button
                onClick={() => {
                  setSelecionando((v) => !v);
                  setSelecionadas(new Set());
                }}
                disabled={!encarregadoId || (data?.length ?? 0) === 0}
                className={`inline-flex items-center gap-2 rounded-md border px-4 py-2 text-sm font-semibold disabled:opacity-50 ${
                  selecionando ? "border-primary bg-primary/10 text-primary" : "border-input bg-background hover:bg-accent"
                }`}
              >
                <CalendarArrowDown size={16} />
                {selecionando ? "Cancelar seleção" : "Mover para outro dia"}
              </button>
            )}
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={enviando || !encarregadoId}
              className="inline-flex items-center gap-2 rounded-md border border-input bg-background px-4 py-2 text-sm font-semibold hover:bg-accent disabled:opacity-50"
            >
              {enviando ? (
                <><Loader2 size={16} className="animate-spin" /> Enviando...</>
              ) : (
                <><Upload size={16} /> Enviar foto</>
              )}
            </button>
            <button
              onClick={baixarZip}
              disabled={baixando || filtradas.length === 0}
              className="inline-flex items-center gap-2 rounded-md bg-primary text-primary-foreground px-4 py-2 text-sm font-semibold hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {baixando ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  {progresso > 0 ? `Baixando ${progresso}/${filtradas.length}...` : "Preparando..."}
                </>
              ) : (
                <>
                  <Download size={16} />
                  Baixar todas (.zip)
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Checklist do dia fixo ao lado das fotos (só administradores): a pessoa
          rola as fotos e marca as etapas sem perder o checklist de vista. */}
      <div className={mostrarChecklist ? "flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start" : ""}>
        {mostrarChecklist && (
          <aside className="lg:col-start-2 lg:row-start-1 lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto">
            {/* key: outro dia/encarregado = painel novo, sem sobra do anterior */}
            <ChecklistFotosPainel
              key={`${encarregadoId}-${dataPasta}`}
              encarregadoId={encarregadoId!}
              data={dataPasta}
            />
          </aside>
        )}
        <div className="space-y-4 min-w-0 lg:col-start-1 lg:row-start-1">
        {selecionando && (
          <div className="sticky top-2 z-20 flex flex-wrap items-center gap-2 p-3 rounded-xl border border-primary/40 bg-card shadow-sm">
            <span className="text-sm font-medium">
              {selecionadas.size === 0
                ? "Toque nas fotos para selecionar"
                : `${selecionadas.size} foto(s) selecionada(s)`}
            </span>
            <button
              onClick={() =>
                setSelecionadas((s) =>
                  filtradas.every((f) => s.has(f.id)) ? new Set() : new Set(filtradas.map((f) => f.id)),
                )
              }
              className="rounded-md border border-input px-3 py-1.5 text-xs hover:bg-accent"
            >
              {filtradas.length > 0 && filtradas.every((f) => selecionadas.has(f.id))
                ? "Desmarcar todas"
                : `Selecionar todas (${filtradas.length})`}
            </button>
            <div className="flex-1" />
            <label className="flex items-center gap-1.5 text-sm text-muted-foreground">
              Mover para o dia
              <input
                type="date"
                value={destino}
                onChange={(e) => setDestino(e.target.value)}
                className="rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground"
              />
            </label>
            <button
              onClick={moverSelecionadas}
              disabled={movendo || selecionadas.size === 0}
              className="inline-flex items-center gap-2 rounded-md bg-primary text-primary-foreground px-4 py-2 text-sm font-semibold hover:opacity-90 disabled:opacity-50"
            >
              {movendo ? <Loader2 size={16} className="animate-spin" /> : <CalendarArrowDown size={16} />}
              Mover
            </button>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl border bg-card">
          <input
            type="text"
            placeholder="Buscar por legenda ou remetente..."
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            className="flex-1 min-w-[200px] rounded-md border border-input bg-background px-3 py-2 text-sm"
          />
          <select
            value={remetenteFiltro}
            onChange={(e) => setRemetenteFiltro(e.target.value)}
            className="rounded-md border border-input bg-background px-2 py-2 text-sm"
          >
            <option value="todos">Todos remetentes</option>
            {remetentes.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
          <div className="flex items-center gap-1 text-xs">
            <span className="text-muted-foreground">Hora:</span>
            <input
              type="time"
              value={horaInicio}
              onChange={(e) => setHoraInicio(e.target.value)}
              className="rounded-md border border-input bg-background px-2 py-1.5 text-sm"
            />
            <span className="text-muted-foreground">até</span>
            <input
              type="time"
              value={horaFim}
              onChange={(e) => setHoraFim(e.target.value)}
              className="rounded-md border border-input bg-background px-2 py-1.5 text-sm"
            />
          </div>
          <select
            value={ordem}
            onChange={(e) => setOrdem(e.target.value as "asc" | "desc")}
            className="rounded-md border border-input bg-background px-2 py-2 text-sm"
          >
            <option value="asc">Mais antigas primeiro</option>
            <option value="desc">Mais recentes primeiro</option>
          </select>
          {(busca || remetenteFiltro !== "todos" || horaInicio || horaFim) && (
            <button
              onClick={() => { setBusca(""); setRemetenteFiltro("todos"); setHoraInicio(""); setHoraFim(""); }}
              className="rounded-md border border-input px-3 py-1.5 text-xs hover:bg-accent"
            >
              Limpar
            </button>
          )}
        </div>

        {isLoading && (
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="aspect-square rounded-md bg-muted animate-pulse" />
            ))}
          </div>
        )}

        {!isLoading && filtradas.length === 0 && (
          <p className="text-muted-foreground py-8 text-center border rounded-md">
            Nenhuma foto registrada nesse dia
          </p>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
          {filtradas.map((f) => (
            <div
              key={f.id}
              onClick={() => (selecionando ? alternarSelecao(f.id) : setAberta(f))}
              className={`group relative aspect-square overflow-hidden rounded-md border bg-muted cursor-pointer ${
                selecionando && selecionadas.has(f.id) ? "ring-4 ring-primary ring-offset-1" : ""
              }`}
            >
              {selecionando && (
                <span
                  className={`absolute top-2 left-2 z-10 flex h-6 w-6 items-center justify-center rounded-md border-2 ${
                    selecionadas.has(f.id) ? "border-primary bg-primary text-primary-foreground" : "border-white bg-black/40"
                  }`}
                >
                  {selecionadas.has(f.id) && <Check size={16} />}
                </span>
              )}
              {f.storage_url ? (
                <img
                  src={f.storage_url}
                  alt={f.caption ?? "Foto"}
                  loading="lazy"
                  className="w-full h-full object-cover group-hover:scale-105 transition"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-xs text-muted-foreground">
                  sem preview
                </div>
              )}
              {!selecionando && <button
                onClick={(e) => { e.stopPropagation(); setConfirmarExcluir(f); }}
                disabled={removendoId === f.id}
                title="Excluir foto"
                className="absolute top-2 right-2 z-10 rounded-md bg-black/60 hover:bg-red-600 text-white p-1.5 opacity-0 group-hover:opacity-100 transition disabled:opacity-50"
              >
                {removendoId === f.id ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
              </button>}
              <div className="absolute bottom-0 inset-x-0 bg-black/70 text-white text-xs px-2 py-1.5 opacity-0 group-hover:opacity-100 transition flex items-center justify-between gap-2 pointer-events-none">
                <span className="font-medium">
                  {f.data_envio &&
                    new Date(f.data_envio).toLocaleTimeString("pt-BR", {
                      timeZone: "America/Sao_Paulo",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                </span>
                {f.caption && <span className="truncate">{f.caption}</span>}
              </div>
            </div>
          ))}
        </div>

        </div>
      </div>

      {aberta && (() => {
        const idx = filtradas.findIndex((f) => f.id === aberta.id);
        const anterior = idx > 0 ? filtradas[idx - 1] : null;
        const proxima = idx >= 0 && idx < filtradas.length - 1 ? filtradas[idx + 1] : null;
        return (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => setAberta(null)}
        >
          {/* Setas de navegação (fora do cartão, estilo galeria) */}
          {anterior && (
            <button
              onClick={(e) => { e.stopPropagation(); setAberta(anterior); }}
              className="absolute left-2 md:left-6 top-1/2 -translate-y-1/2 z-10 rounded-full bg-black/50 hover:bg-black/70 text-white p-2 md:p-3"
              title="Foto anterior (←)"
            >
              <ChevronLeft size={26} />
            </button>
          )}
          {proxima && (
            <button
              onClick={(e) => { e.stopPropagation(); setAberta(proxima); }}
              className="absolute right-2 md:right-6 top-1/2 -translate-y-1/2 z-10 rounded-full bg-black/50 hover:bg-black/70 text-white p-2 md:p-3"
              title="Próxima foto (→)"
            >
              <ChevronRight size={26} />
            </button>
          )}

          <div
            className="max-w-5xl w-full bg-card rounded-lg overflow-hidden"
            onClick={(e) => e.stopPropagation()}
            onTouchStart={(e) => {
              (e.currentTarget as any)._swipeX = e.touches[0].clientX;
            }}
            onTouchEnd={(e) => {
              const x0 = (e.currentTarget as any)._swipeX;
              if (typeof x0 !== "number") return;
              const dx = e.changedTouches[0].clientX - x0;
              if (Math.abs(dx) > 60) {
                if (dx < 0 && proxima) setAberta(proxima);
                if (dx > 0 && anterior) setAberta(anterior);
              }
            }}
          >
            {aberta.storage_url && (
              <img
                src={aberta.storage_url}
                alt={aberta.caption ?? ""}
                className="w-full max-h-[70vh] object-contain bg-black"
              />
            )}
            <div className="p-4 space-y-2">
              <div className="flex items-center justify-between gap-4 flex-wrap">
                <div>
                  <p className="text-sm font-medium">{aberta.remetente_nome ?? "—"}</p>
                  <p className="text-xs text-muted-foreground">
                    {aberta.data_envio &&
                      new Date(aberta.data_envio).toLocaleString("pt-BR", {
                        timeZone: "America/Sao_Paulo",
                      })}
                    {idx >= 0 && (
                      <span className="ml-2 text-muted-foreground/70">
                        · {idx + 1} de {filtradas.length}
                      </span>
                    )}
                  </p>
                </div>
                <div className="flex gap-2">
                  {aberta.storage_url && (
                    <a
                      href={aberta.storage_url}
                      download
                      target="_blank"
                      rel="noreferrer"
                      className="rounded-md border border-input px-3 py-1.5 text-sm hover:bg-accent"
                    >
                      Baixar foto
                    </a>
                  )}
                  <button
                    onClick={() => setConfirmarExcluir(aberta)}
                    disabled={removendoId === aberta.id}
                    className="inline-flex items-center gap-1 rounded-md border border-red-300 text-red-600 px-3 py-1.5 text-sm hover:bg-red-50 disabled:opacity-50"
                  >
                    {removendoId === aberta.id ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                    Excluir
                  </button>
                  <button
                    onClick={() => setAberta(null)}
                    className="rounded-md border border-input px-3 py-1.5 text-sm hover:bg-accent"
                  >
                    Fechar
                  </button>
                </div>
              </div>
              {aberta.caption && <p className="text-sm">{aberta.caption}</p>}
            </div>
          </div>
        </div>
        );
      })()}

      <AlertDialog
        open={!!confirmarExcluir}
        onOpenChange={(o) => !o && !removendoId && setConfirmarExcluir(null)}
      >
        <AlertDialogContent className="border-red-200">
          <AlertDialogHeader>
            <div className="mx-auto mb-2 flex h-14 w-14 items-center justify-center rounded-full bg-red-100">
              <AlertTriangle className="h-7 w-7 text-red-600" />
            </div>
            <AlertDialogTitle className="text-center text-xl font-bold text-red-700">
              Excluir esta foto?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-center">
              Esta ação é <span className="font-semibold text-red-600">permanente</span> e a foto
              não poderá ser recuperada.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="sm:justify-center gap-2">
            <AlertDialogCancel disabled={!!removendoId}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              disabled={!!removendoId}
              onClick={async (e) => {
                e.preventDefault();
                const alvo = confirmarExcluir;
                if (!alvo) return;
                await deletarFoto(alvo);
                setConfirmarExcluir(null);
              }}
              className="bg-red-600 text-white hover:bg-red-700 focus:ring-red-600"
            >
              {removendoId ? (
                <><Loader2 size={14} className="mr-1.5 animate-spin" /> Excluindo...</>
              ) : (
                <><Trash2 size={14} className="mr-1.5" /> Sim, excluir</>
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
