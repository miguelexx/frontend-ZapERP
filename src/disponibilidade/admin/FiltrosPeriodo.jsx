/** "YYYY-MM-DD" de hoje (± dias) no fuso da empresa. */
function dataLocal(tz, dias = 0) {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz || "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + dias * 86400000));
  } catch {
    return new Date(Date.now() + dias * 86400000).toISOString().slice(0, 10);
  }
}

export function filtrosIniciais(tz) {
  return { de: dataLocal(tz, -6), ate: dataLocal(tz), usuario_id: "", departamento_id: "", tipo: "" };
}

export function paraParams(f) {
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v !== "" && v != null));
}

/** Filtros de período, atendente, departamento e tipo (histórico e indicadores). */
export default function FiltrosPeriodo({ equipe, filtros, onMudar, tipos = null, children }) {
  const set = (p) => onMudar({ ...filtros, ...p });
  const tz = equipe.fuso?.timezone;
  const hoje = dataLocal(tz);
  const atalhos = [
    { rotulo: "Hoje", de: hoje, ate: hoje },
    { rotulo: "Ontem", de: dataLocal(tz, -1), ate: dataLocal(tz, -1) },
    { rotulo: "7 dias", de: dataLocal(tz, -6), ate: hoje },
    { rotulo: "30 dias", de: dataLocal(tz, -29), ate: hoje },
    { rotulo: "Este mês", de: `${hoje.slice(0, 8)}01`, ate: hoje },
  ];
  return (
    <div className="dspa-filtros dspa-filtros--periodo" role="search">
      <div className="dspa-status" role="group" aria-label="Período">
        {atalhos.map((a) => {
          const ativo = filtros.de === a.de && filtros.ate === a.ate;
          return <button key={a.rotulo} type="button" className={`dspa-chip${ativo ? " is-ativo" : ""}`} aria-pressed={ativo} onClick={() => set({ de: a.de, ate: a.ate })}>{a.rotulo}</button>;
        })}
      </div>
      <label className="dspa-data">De <input type="date" className="dsp-input" value={filtros.de} max={filtros.ate} onChange={(e) => e.target.value && set({ de: e.target.value })} /></label>
      <label className="dspa-data">Até <input type="date" className="dsp-input" value={filtros.ate} min={filtros.de} onChange={(e) => e.target.value && set({ ate: e.target.value })} /></label>
      <select className="dsp-input" aria-label="Atendente" value={filtros.usuario_id} onChange={(e) => set({ usuario_id: e.target.value })}>
        <option value="">Todos os atendentes</option>
        {(equipe.itens || []).map((i) => <option key={i.id} value={i.id}>{i.nome}</option>)}
      </select>
      <select className="dsp-input" aria-label="Departamento" value={filtros.departamento_id} onChange={(e) => set({ departamento_id: e.target.value })}>
        <option value="">Todos os departamentos</option>
        {(equipe.departamentos || []).map((d) => <option key={d.id} value={d.id}>{d.nome}</option>)}
      </select>
      {tipos ? (
        <select className="dsp-input" aria-label="Tipo de ausência" value={filtros.tipo} onChange={(e) => set({ tipo: e.target.value })}>
          <option value="">Todos os tipos</option>
          {tipos.map((t) => <option key={t.id} value={t.id}>{t.rotulo}</option>)}
        </select>
      ) : null}
      {children}
    </div>
  );
}
