import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { auth } from './firebase';
import { postApi, mensajeServidor } from './api';
import Login from './Login';
import {
  canalesObras, canalesFeds, canalesConstructora, vendedorOptions, tipoConstruccionOptions, normalizar, todasLasComunas, regionDeComuna, regionesYComunas,
  etapasObra, etapasCortas, estadosEspeciales, universoDe, nombreUniverso, esCasaMatriz, clavesCliente, type Universo,
} from './datos';
import { useUbicacion, pedirPosicion, distanciaMetros, type Posicion } from './ubicacion';
import './radar.css';

// El mapa se carga solo cuando alguien lo abre (Leaflet pesa ~150 kB).
const Mapa = lazy(() => import('./Mapa'));
const tieneCoords = (o: Obra) => ['Latitud', 'Longitud'].every(k => { const n = Number(String(o[k] ?? '').replace(',', '.')); return isFinite(n) && n !== 0; });

// ---------- Tipos y utilidades ----------
type Obra = Record<string, unknown>;
interface Cliente { empresa: string; rut: string; }
interface Usuario { vendedor: string; rol: 'vendedor' | 'jefe zonal' | 'jefatura'; correo: string; equipo?: string[]; }

const txt = (o: Obra | null | undefined, k: string) => String(o?.[k] ?? '').trim();
const universoObra = (o: Obra) => universoDe(txt(o, 'Estado de Obra'), txt(o, 'Canal'));
const casaMatriz = (o: Obra) => esCasaMatriz(txt(o, 'Estado de Obra'), txt(o, 'Canal'));
// Para los campos de texto: sin recortar, o los espacios al final se borran mientras se escribe.
const crudo = (o: Obra | null | undefined, k: string) => String(o?.[k] ?? '');
const DIA = 86400000;

function diasDesde(valor: unknown): number | null {
  if (!valor) return null;
  const s = String(valor);
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); // 14/1/2026
  const d = m ? new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])) : new Date(s);
  if (isNaN(d.getTime())) return null;
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / DIA));
}
function textoDias(d: number | null) {
  if (d === null) return 'Nunca actualizada';
  if (d === 0) return 'Actualizada hoy';
  if (d === 1) return 'Actualizada ayer';
  return `Hace ${d} días`;
}
const claseDias = (d: number | null) => (d === null || d > 90 ? 'bad' : d > 45 ? 'warn' : 'ok');
const formatoDistancia = (m: number) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`);

// ---------- Piezas reutilizables ----------
function Chips({ opciones, valor, onCambio, etiqueta, chico }: {
  opciones: string[]; valor: string; onCambio: (v: string) => void; etiqueta: string; chico?: boolean;
}) {
  return (
    <div className="chips" role="group" aria-label={etiqueta}>
      {opciones.map(o => (
        <button key={o} type="button" className={`chip${chico ? ' chip-sm' : ''}`}
          aria-pressed={normalizar(valor) === normalizar(o)}
          onClick={() => onCambio(normalizar(valor) === normalizar(o) ? '' : o)}>
          {o}
        </button>
      ))}
    </div>
  );
}

// Barra de etapas: se toca la etapa en que está la obra.
function BarraEtapas({ estado, onCambio }: { estado: string; onCambio: (v: string) => void }) {
  const idx = etapasObra.findIndex(e => normalizar(e) === normalizar(estado));
  return (
    <>
      <div className="track track-big" role="radiogroup" aria-label="Etapa de la obra">
        {etapasObra.map((e, i) => (
          <button key={e} type="button" role="radio" aria-checked={i === idx}
            className={i === idx ? 'now' : i < idx ? 'on' : ''} onClick={() => onCambio(e)}>
            <span className="bar" />
            <span className="lbl">{etapasCortas[e]}</span>
          </button>
        ))}
      </div>
      <div className="track-extra">
        {estadosEspeciales.filter(e => e !== 'No Aplica').map(e => (
          <button key={e} type="button" className="chip chip-sm" aria-pressed={normalizar(estado) === normalizar(e)}
            onClick={() => onCambio(e)}>{e === 'Sin Información' ? 'No sé en qué etapa está' : e}</button>
        ))}
      </div>
    </>
  );
}

function MiniEtapas({ estado }: { estado: string }) {
  const idx = etapasObra.findIndex(e => normalizar(e) === normalizar(estado));
  if (idx === -1) {
    return normalizar(estado) === 'detenida' ? <span className="track-tag">Detenida</span> : null;
  }
  return (
    <span className="track track-mini" aria-label={`Etapa: ${etapasCortas[etapasObra[idx]]}`} title={etapasCortas[etapasObra[idx]]}>
      {etapasObra.map((e, i) => <span key={e} className={i === idx ? 'now' : i < idx ? 'on' : ''} />)}
    </span>
  );
}

function Autocompletar({ id, valor, onTexto, onElegir, opciones, placeholder }: {
  id: string; valor: string; onTexto: (v: string) => void; onElegir: (o: { label: string; sub?: string }) => void;
  opciones: { label: string; sub?: string }[]; placeholder?: string;
}) {
  const [abierto, setAbierto] = useState(false);
  const [activo, setActivo] = useState(0);
  const visibles = abierto && valor.trim().length >= 2 ? opciones.slice(0, 8) : [];
  const elegir = (o: { label: string; sub?: string }) => { onElegir(o); setAbierto(false); };
  return (
    <div className="ac">
      <input id={id} className="input" value={valor} placeholder={placeholder} autoComplete="off"
        role="combobox" aria-expanded={visibles.length > 0} aria-controls={`${id}-lista`}
        onChange={e => { onTexto(e.target.value); setAbierto(true); setActivo(0); }}
        onFocus={() => setAbierto(true)}
        onBlur={() => setTimeout(() => setAbierto(false), 150)}
        onKeyDown={e => {
          if (!visibles.length) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); setActivo(a => Math.min(a + 1, visibles.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActivo(a => Math.max(a - 1, 0)); }
          if (e.key === 'Enter') { e.preventDefault(); elegir(visibles[activo]); }
          if (e.key === 'Escape') setAbierto(false);
        }} />
      {visibles.length > 0 && (
        <ul className="ac-list" id={`${id}-lista`} role="listbox">
          {visibles.map((o, i) => (
            <li key={o.label + (o.sub || '')} role="option" aria-selected={i === activo} onMouseDown={() => elegir(o)}>
              {o.label}{o.sub && <small>{o.sub}</small>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const IconoBuscar = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
    <circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" />
  </svg>
);

// ---------- Pantalla 1: mis obras ----------
// Resumen de una cartera, ordenado por lo que más importa para vender:
// obra gruesa y fundaciones primero; después preliminares (aún temprano) y terminaciones (ya tarde).
const ETAPAS_RESUMEN: { etapa: string; nombre: string; clave?: boolean }[] = [
  { etapa: 'Obra Gruesa', nombre: 'Obra gruesa', clave: true },
  { etapa: 'Fundaciones', nombre: 'Fundaciones', clave: true },
  { etapa: 'Obras Preliminares', nombre: 'Obras preliminares' },
  { etapa: 'Terminaciones', nombre: 'Terminaciones' },
];

// Una casa matriz cuenta solo si el vendedor anotó una gestión (Próximos Pasos).
const conGestion = (c: Obra) => txt(c, 'Próximos Pasos') !== '';

function ResumenVendedor({ nombre, obras, universo, matrices = 0 }: { nombre: string; obras: Obra[]; universo: Universo; matrices?: number }) {
  const porEtapa = new Map<string, number>();
  const porCanal = new Map<string, number>();
  let compran = 0, atrasadas = 0;
  for (const o of obras) {
    const e = normalizar(txt(o, 'Estado de Obra'));
    porEtapa.set(e, (porEtapa.get(e) || 0) + 1);
    const c = txt(o, 'Canal') || 'Sin canal';
    porCanal.set(c, (porCanal.get(c) || 0) + 1);
    if (normalizar(txt(o, 'Les Vendemos?')) === 'si') compran++;
    const d = diasDesde(o['Última Actualización']);
    if (d === null || d > 45) atrasadas++;
  }
  return (
    <div className="resumen" aria-live="polite">
      {universo === 'obras'
        ? <p className="resumen-t"><strong>{nombre}</strong> tiene <strong>{obras.length}</strong> {obras.length === 1 ? 'obra' : 'obras'}{matrices > 0 && <> y gestionó <strong>{matrices}</strong> {matrices === 1 ? 'casa matriz' : 'casas matrices'}</>}</p>
        : <p className="resumen-t"><strong>{nombre}</strong> tiene <strong>{obras.length}</strong> FEDS</p>}
      <div className="resumen-g">
        {universo === 'obras'
          ? ETAPAS_RESUMEN.map(x => (
            <div key={x.etapa} className={x.clave ? 'clave' : ''}><b>{porEtapa.get(normalizar(x.etapa)) || 0}</b><span>{x.nombre}</span></div>
          ))
          : [...porCanal.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([c, n]) => (
            <div key={c}><b>{n}</b><span>{c}</span></div>
          ))}
        <div className="sep"><b>{compran}</b><span>Nos compran</span></div>
        <div><b>{atrasadas}</b><span>{universo === 'obras' ? 'Más de 45 días sin actualizar' : 'Más de 45 días sin visita'}</span></div>
      </div>
    </div>
  );
}

// Región de una obra con el nombre oficial (acepta variantes como "Santiago" o "Arica").
const REGIONES = regionesYComunas.map(r => r.region);
const SIN_REGION = '__sin_region__';
function regionDe(o: Obra) {
  const v = normalizar(txt(o, 'Región'));
  if (!v) return '';
  return REGIONES.find(r => { const n = normalizar(r); return n === v || n.includes(v) || v.includes(n); }) || txt(o, 'Región').trim();
}

function MisObras({ usuario, universo, obras, cuentas, cargando, error, posicion, onAbrir, onNueva, onUniverso }: {
  usuario: Usuario; universo: Universo; obras: Obra[]; cuentas: Obra[]; cargando: boolean; error: string; posicion: Posicion | null;
  onAbrir: (o: Obra) => void; onNueva: (texto: string) => void; onUniverso: (u: Universo | null) => void;
}) {
  const esObras = universo === 'obras';
  const [busqueda, setBusqueda] = useState('');
  const [vendedor, setVendedor] = useState('');
  const [region, setRegion] = useState('');
  const [foco, setFoco] = useState<{ id: string; n: number } | null>(null);
  const [orden, setOrden] = useState<'pendientes' | 'recientes'>('pendientes');
  const [limite, setLimite] = useState(40);
  const [modo, setModo] = useState<'lista' | 'mapa'>(() => { try { return localStorage.getItem('radar-modo') === 'mapa' ? 'mapa' : 'lista'; } catch { return 'lista'; } });
  const veVarias = usuario.rol !== 'vendedor';
  const cambiarModo = (m: 'lista' | 'mapa') => { setModo(m); try { localStorage.setItem('radar-modo', m); } catch { /* sin almacenamiento */ } };
  const verEnMapa = (o: Obra) => { setFoco({ id: txt(o, 'ID'), n: Date.now() }); cambiarModo('mapa'); };

  // Filtro por región: solo jefatura. Las regiones van de norte a sur; las que no calzan, al final.
  const esJefatura = usuario.rol === 'jefatura';
  const regiones = useMemo(() => {
    const c = new Map<string, number>();
    if (esJefatura) for (const o of obras) { const r = regionDe(o); c.set(r, (c.get(r) || 0) + 1); }
    const orden = (r: string) => { const i = REGIONES.indexOf(r); return r === '' ? 999 : i === -1 ? 500 : i; };
    return [...c.entries()].sort((a, b) => orden(a[0]) - orden(b[0]) || a[0].localeCompare(b[0]));
  }, [obras, esJefatura]);
  // region: '' = todas; SIN_REGION = obras sin región anotada.
  const claveRegion = region === SIN_REGION ? '' : region;
  const filtraRegion = esJefatura && region !== '' && regiones.some(([r]) => r === claveRegion);
  const enRegion = useMemo(() => (filtraRegion ? obras.filter(o => regionDe(o) === claveRegion) : obras),
    [obras, filtraRegion, claveRegion]);

  // Cantidad de obras de cada vendedor (dentro de la región elegida), para los botones del filtro.
  const conteo = useMemo(() => {
    const c = new Map<string, number>();
    if (veVarias) for (const o of enRegion) { const v = txt(o, 'Vendedor'); if (v) c.set(v, (c.get(v) || 0) + 1); }
    return c;
  }, [enRegion, veVarias]);
  const vendedores = useMemo(() => [...conteo.keys()].sort(), [conteo]);

  const lista = useMemo(() => {
    const q = normalizar(busqueda);
    const filtradas = enRegion.filter(o => {
      if (vendedor && normalizar(txt(o, 'Vendedor')) !== normalizar(vendedor)) return false;
      if (!q) return true;
      return ['Empresa', 'Obra / PDV', 'Comuna', 'ID', 'Dirección'].some(k => normalizar(txt(o, k)).includes(q));
    });
    const dias = (o: Obra) => diasDesde(o['Última Actualización']);
    return filtradas.sort((a, b) => {
      const da = dias(a) ?? 99999, db = dias(b) ?? 99999;
      return orden === 'pendientes' ? db - da : da - db;
    });
  }, [enRegion, busqueda, vendedor, orden]);

  const atrasadas = useMemo(() => obras.filter(o => { const d = diasDesde(o['Última Actualización']); return d === null || d > 45; }).length, [obras]);
  const cosa = esObras ? 'obras' : 'FEDS';
  // Casas matrices con gestión, por vendedor (de la cuenta o, si no tiene, del que la gestionó: el de la cuenta).
  const gestionadas = useMemo(() => (esObras ? cuentas.filter(conGestion) : []), [cuentas, esObras]);
  const nGestion = (v?: string) => gestionadas.filter(c => !v || normalizar(txt(c, 'Vendedor')) === normalizar(v)).length;
  const titulo = usuario.rol === 'jefatura' ? (esObras ? 'Todas las obras' : 'Todos los FEDS')
    : usuario.rol === 'jefe zonal' ? `Tus ${cosa} y las de tu equipo` : `Tus ${cosa}`;

  return (
    <>
      <div className="seg seg-universo" role="tablist" aria-label="Radar">
        {(['obras', 'feds'] as Universo[]).map(u => (
          <button key={u} role="tab" aria-selected={universo === u} onClick={() => onUniverso(u)}>{nombreUniverso[u]}</button>
        ))}
      </div>
      <h1 className="rc-title">{titulo}</h1>
      <p className="rc-sub">
        {cargando ? `Cargando ${cosa}…` : esObras
          ? `${obras.length} obras${gestionadas.length ? ` y ${gestionadas.length} casas matrices con gestión` : ''}. ${atrasadas} llevan más de 45 días sin actualizar.`
          : `${obras.length} ferreterías, distribuidores y especialistas. ${atrasadas} llevan más de 45 días sin visita.`}
      </p>

      <div className="rc-actions">
        <div>
          <label className="rc-search">
            <IconoBuscar />
            <input type="search" value={busqueda} onChange={e => { setBusqueda(e.target.value); setLimite(40); }}
              placeholder={esObras ? 'Buscar obra para actualizarla' : 'Buscar ferretería, distribuidor…'} aria-label="Buscar" disabled={cargando} />
          </label>
          <p className="rc-search-hint">Por empresa, {esObras ? 'nombre de obra' : 'sucursal'}, comuna o dirección.</p>
        </div>
        <button className="btn btn-primary" onClick={() => onNueva(busqueda)} disabled={cargando}>
          {esObras ? '+ Agregar obra' : '+ Agregar FEDS'}
        </button>
      </div>

      <div className="rc-filters">
        <div className="seg" role="tablist" aria-label="Ver como">
          <button role="tab" aria-selected={modo === 'lista'} onClick={() => cambiarModo('lista')}>Lista</button>
          <button role="tab" aria-selected={modo === 'mapa'} onClick={() => cambiarModo('mapa')}>Mapa</button>
        </div>
        {modo === 'lista' && <>
          <span className="label">Ordenar:</span>
          <button className="chip chip-sm" aria-pressed={orden === 'pendientes'} onClick={() => setOrden('pendientes')}>Más atrasadas primero</button>
          <button className="chip chip-sm" aria-pressed={orden === 'recientes'} onClick={() => setOrden('recientes')}>Recién actualizadas</button>
        </>}
      </div>
      {esJefatura && regiones.length > 1 && (
        <div className="rc-filters">
          <label className="label" htmlFor="filtro-region">Región:</label>
          <select id="filtro-region" className="rc-select" value={region}
            onChange={e => { setRegion(e.target.value); setVendedor(''); setLimite(40); }}>
            <option value="">Todas ({obras.length})</option>
            {regiones.map(([r, n]) => (
              <option key={r || SIN_REGION} value={r === '' ? SIN_REGION : r}>{r || 'Sin región'} ({n})</option>
            ))}
          </select>
        </div>
      )}
      {veVarias && vendedores.length > 1 && (
        <div className="rc-filters">
          <span className="label">Vendedor:</span>
          <button className="chip chip-sm" aria-pressed={!vendedor} onClick={() => setVendedor('')}>Todos <span className="n">{enRegion.length}</span></button>
          {vendedores.map(v => (
            <button key={v} className="chip chip-sm" aria-pressed={vendedor === v} onClick={() => setVendedor(vendedor === v ? '' : v)}>
              {v} <span className="n">{conteo.get(v)}</span>
            </button>
          ))}
        </div>
      )}
      {!veVarias && !cargando && obras.length > 0 && (
        <ResumenVendedor universo={universo} nombre="Tu cartera" obras={obras} matrices={nGestion(usuario.vendedor)} />
      )}
      {veVarias && vendedor && !cargando && (
        <ResumenVendedor universo={universo} nombre={vendedor} obras={enRegion.filter(o => normalizar(txt(o, 'Vendedor')) === normalizar(vendedor))} matrices={nGestion(vendedor)} />
      )}

      {error && <p className="notice">{error}</p>}
      {cargando && <div className="loading">Cargando…</div>}

      {!cargando && !error && modo === 'mapa' && (
        <Suspense fallback={<div className="loading">Cargando mapa…</div>}>
          <Mapa obras={lista} veVendedor={veVarias} onAbrir={onAbrir} miPosicion={posicion} foco={foco} />
        </Suspense>
      )}

      {!cargando && !error && modo === 'lista' && (
        <div className="rc-list">
          {lista.length === 0 ? (
            <div className="empty">
              {busqueda
                ? <><p>No hay {cosa} que coincidan con “{busqueda}”.</p><p>Si es nuevo, agrégalo al radar.</p></>
                : <p>Todavía no tienes {cosa} en el radar.</p>}
              <button className="btn btn-primary" onClick={() => onNueva(busqueda)}>{esObras ? '+ Agregar obra' : '+ Agregar FEDS'}</button>
            </div>
          ) : (
            <>
              {lista.slice(0, limite).map(o => {
                const d = diasDesde(o['Última Actualización']);
                const enMapa = tieneCoords(o);
                return (
                  <div key={txt(o, 'ID')} className={`rc-row-wrap${enMapa ? ' con-mapa' : ''}`}>
                  <button className="rc-row" onClick={() => onAbrir(o)}>
                    <span>
                      <span className="rc-row-name">{txt(o, 'Obra / PDV') || 'Sin nombre'}</span><br />
                      <span className="rc-row-company">{txt(o, 'Empresa')}</span>
                    </span>
                    <span className="rc-row-side"><span className={`fresh ${claseDias(d)}`}>{textoDias(d)}</span></span>
                    <span className="rc-row-meta">
                      <span>{[txt(o, 'Comuna'), usuario.rol === 'jefatura' ? txt(o, 'ID') : ''].filter(Boolean).join(', ')}</span>
                      {veVarias && <span>{txt(o, 'Vendedor')}</span>}
                      {esObras
                        ? <MiniEtapas estado={txt(o, 'Estado de Obra')} />
                        : txt(o, 'Canal') && <span className="track-tag canal">{txt(o, 'Canal')}</span>}
                    </span>
                  </button>
                  {enMapa && (
                    <button type="button" className="rc-row-mapa" onClick={() => verEnMapa(o)} aria-label={`Ver ${txt(o, 'Obra / PDV') || 'obra'} en el mapa`}>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z" /><circle cx="12" cy="10" r="2.5" /></svg>
                      Mapa
                    </button>
                  )}
                  </div>
                );
              })}
              {lista.length > limite && (
                <div className="rc-more">
                  <button className="btn btn-ghost btn-small" onClick={() => setLimite(l => l + 40)}>
                    Mostrar 40 más (quedan {lista.length - limite})
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
}

// ---------- Pantalla 2: actualizar una obra ----------
// Texto que explica cómo está ubicada la obra en el mapa.
function textoUbicacion(o: Obra) {
  const est = txt(o, 'Ubicación en mapa');
  if (!txt(o, 'Latitud')) {
    if (est === 'No encontrada') return 'No se encontró su dirección en el mapa.';
    return txt(o, 'ID') ? 'Todavía no está en el mapa; se ubicará sola por su dirección.' : 'Se ubicará por la dirección al agregarla.';
  }
  if (est === 'GPS en obra') return 'Marcada con el GPS estando en el lugar.';
  if (est.startsWith('Comuna')) return 'Ubicación aproximada: centro de la comuna.';
  return 'Ubicada por su dirección.';
}

// Botón "Estoy en la obra": guarda la posición del teléfono como ubicación de la obra.
// Comuna con autocompletado: al elegirla, la región se completa sola.
function CampoComuna({ id, comuna, onElegir }: { id: string; comuna: string; onElegir: (comuna: string, region: string) => void }) {
  const [texto, setTexto] = useState(comuna);
  const opciones = useMemo(() => {
    const q = normalizar(texto);
    return q.length < 2 ? [] : todasLasComunas.filter(c => normalizar(c.comuna).includes(q))
      .sort((a, b) => Number(!normalizar(a.comuna).startsWith(q)) - Number(!normalizar(b.comuna).startsWith(q)))
      .map(c => ({ label: c.comuna, sub: c.region }));
  }, [texto]);
  return (
    <Autocompletar id={id} valor={texto} placeholder="Escribe la comuna" opciones={opciones}
      onTexto={setTexto} onElegir={o => { setTexto(o.label); onElegir(o.label, regionDeComuna(o.label)); }} />
  );
}

// Actores de la obra: además de la empresa a la que le vendemos (la constructora).
const ACTORES = [
  { k: 'Mandante / Inmobiliaria', ayuda: 'dueño del proyecto; aparece en el permiso de edificación' },
  { k: 'Arquitecto', ayuda: 'oficina o profesional; decide qué se especifica' },
];

function MarcarEnObra({ datos, onMarcar, esObra = true }: { datos: Obra; onMarcar: (p: Posicion) => void; esObra?: boolean }) {
  const [buscando, setBuscando] = useState(false);
  const [error, setError] = useState('');
  const marcar = async () => {
    setBuscando(true); setError('');
    try { onMarcar(await pedirPosicion()); } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo obtener tu ubicación.'); }
    setBuscando(false);
  };
  return (
    <div className="ubic">
      <p className="ubic-t"><b>En el mapa:</b> {textoUbicacion(datos)}</p>
      <button type="button" className="btn btn-ghost btn-small" onClick={marcar} disabled={buscando}>
        {buscando ? 'Buscando tu ubicación…' : esObra ? 'Estoy en la obra: marcarla aquí' : 'Estoy en el local: marcarlo aquí'}
      </button>
      {error && <p className="auto-note aviso">{error}</p>}
    </div>
  );
}
const conPosicion = (p: Posicion) => ({ 'Latitud': String(p.lat), 'Longitud': String(p.lng), 'Ubicación en mapa': 'GPS en obra' });

// Casa matriz de la constructora de una obra: no es una obra ni se cuenta en el radar,
// pero el vendedor ve su dirección y contacto y registra aquí lo que gestiona con la oficina central.
function CasaMatrizObra({ obra, cuenta, onCuenta, avisar }: {
  obra: Obra; cuenta: Obra | null; onCuenta: (c: Obra) => void; avisar: (m: string, error?: boolean) => void;
}) {
  const [abierto, setAbierto] = useState(false);
  const [pasos, setPasos] = useState('');
  const [contacto, setContacto] = useState(crudo(cuenta, 'Contacto'));
  const [compran, setCompran] = useState(txt(cuenta, 'Les Vendemos?'));
  const [dir, setDir] = useState('');
  const [lugar, setLugar] = useState({ comuna: '', region: '' });
  const [guardando, setGuardando] = useState(false);
  const d = cuenta ? diasDesde(cuenta['Última Actualización']) : null;

  const guardar = async () => {
    if (!pasos.trim()) { avisar('Escribe qué gestión hiciste con la casa matriz.', true); return; }
    setGuardando(true);
    try {
      if (cuenta) {
        const updates: Record<string, string> = { 'Próximos Pasos': pasos.trim() };
        if (contacto.trim() !== txt(cuenta, 'Contacto')) updates['Contacto'] = contacto.trim();
        if (compran && compran !== txt(cuenta, 'Les Vendemos?')) updates['Les Vendemos?'] = compran;
        const r = await postApi<{ row?: Obra }>({ action: 'editObra', id: txt(cuenta, 'ID'), updates });
        if (r.status !== 'success') throw new Error(mensajeServidor(r.message));
        onCuenta(r.data?.row || { ...cuenta, ...updates });
      } else {
        const data = {
          'Empresa': txt(obra, 'Empresa'), 'Rut Empresa': txt(obra, 'Rut Empresa'), 'Canal': txt(obra, 'Canal'), 'Vendedor': txt(obra, 'Vendedor'),
          'Próximos Pasos': pasos.trim(), 'Contacto': contacto.trim(), 'Les Vendemos?': compran,
          'Dirección': dir.trim(), 'Comuna': lugar.comuna, 'Región': lugar.region,
        };
        const r = await postApi<Obra>({ action: 'createCuenta', data });
        if (r.status !== 'success' || !r.data) throw new Error(mensajeServidor(r.message));
        onCuenta(r.data);
      }
      setPasos(''); setAbierto(false);
      avisar('Gestión con la casa matriz registrada.');
    } catch (e) {
      avisar(e instanceof Error ? e.message : 'No se pudo guardar.', true);
    }
    setGuardando(false);
  };

  return (
    <div className="q">
      <p className="q-title">Casa matriz de {txt(obra, 'Empresa') || 'la constructora'}</p>
      {cuenta ? (
        <>
          <p className="q-help">{[txt(cuenta, 'Dirección'), txt(cuenta, 'Comuna')].filter(Boolean).join(', ') || 'Sin dirección registrada.'}</p>
          {txt(cuenta, 'Contacto') && <p className="cm-dato"><b>Contacto:</b> {txt(cuenta, 'Contacto')}</p>}
          <p className="cm-dato"><b>Última gestión:</b> {txt(cuenta, 'Próximos Pasos')
            ? <>{txt(cuenta, 'Próximos Pasos')} <span className={`fresh ${claseDias(d)}`}>{textoDias(d)}</span></>
            : 'ninguna todavía.'}</p>
        </>
      ) : (
        <p className="q-help">Esta constructora no tiene casa matriz en el radar. Si gestionaste algo con su oficina central, regístralo aquí y quedará creada.</p>
      )}
      {!abierto ? (
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setAbierto(true)}>Registrar gestión con la casa matriz</button>
      ) : (
        <div className="cm-form">
          <label className="field"><span>¿Qué hiciste con la casa matriz? <small>reunión, llamada, cotización…</small></span>
            <textarea className="textarea" value={pasos} autoFocus placeholder="Ej.: Reunión con adquisiciones; enviar lista de precios el lunes"
              onChange={e => setPasos(e.target.value)} /></label>
          <label className="field"><span>Contacto <small>nombre, cargo, teléfono o correo</small></span>
            <textarea className="textarea" value={contacto} onChange={e => setContacto(e.target.value)} /></label>
          <div className="field"><span>¿Nos compran?</span>
            <Chips etiqueta="¿Nos compran? (casa matriz)" opciones={['Sí', 'No']} valor={compran} onCambio={setCompran} /></div>
          {!cuenta && <>
            <label className="field"><span>Dirección de la casa matriz <small>opcional</small></span>
              <input className="input" value={dir} placeholder="Calle y número" onChange={e => setDir(e.target.value)} /></label>
            <label className="field" htmlFor="cm-comuna"><span>Comuna <small>opcional</small></span></label>
            <CampoComuna id="cm-comuna" comuna="" onElegir={(c, r) => setLugar({ comuna: c, region: r })} />
          </>}
          <div className="chips" style={{ marginTop: 12 }}>
            <button type="button" className="btn btn-primary btn-small" onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar gestión'}</button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => { setAbierto(false); setPasos(''); }} disabled={guardando}>Cancelar</button>
          </div>
        </div>
      )}
    </div>
  );
}

function FichaObra({ usuario, universo, obra, cuenta, posicion, onVolver, onGuardada, onCuenta, avisar }: {
  usuario: Usuario; universo: Universo; obra: Obra; cuenta: Obra | null; posicion: Posicion | null;
  onVolver: () => void; onGuardada: (o: Obra) => void; onCuenta: (c: Obra) => void; avisar: (m: string, error?: boolean) => void;
}) {
  const [datos, setDatos] = useState<Obra>(obra);
  const [guardando, setGuardando] = useState(false);
  const set = (k: string, v: string) => setDatos(d => ({ ...d, [k]: v }));
  // Las obras tienen etapa; los FEDS y las casas matrices no.
  const matriz = universo === 'obras' && casaMatriz(obra);
  const esObra = universo === 'obras' && !matriz;

  const cambios = useMemo(() => {
    const c: Record<string, string> = {};
    for (const k of Object.keys(datos)) if (txt(datos, k) !== txt(obra, k)) c[k] = txt(datos, k);
    return c;
  }, [datos, obra]);
  const hayCambios = Object.keys(cambios).length > 0;
  const d = diasDesde(obra['Última Actualización']);

  const guardar = async () => {
    setGuardando(true);
    try {
      const r = await postApi<{ row?: Obra }>({
        action: 'editObra', id: txt(obra, 'ID'), updates: cambios,
      });
      if (r.status !== 'success') throw new Error(mensajeServidor(r.message));
      onGuardada(r.data?.row || { ...obra, ...cambios });
      avisar(hayCambios ? 'Cambios guardados y visita registrada.' : 'Visita registrada.');
    } catch (e) {
      avisar(e instanceof Error ? e.message : 'No se pudo guardar.', true);
    }
    setGuardando(false);
  };

  return (
    <>
      <button className="btn-link back" onClick={onVolver}>‹ Volver a {universo === 'obras' ? 'las obras' : 'los FEDS'}</button>
      <div className="sheet sheet-head">
        <div className="company">{txt(obra, 'Empresa')}</div>
        <h1 className="rc-title">{txt(obra, 'Obra / PDV') || 'Sin nombre'}</h1>
        <div className="meta">
          {usuario.rol === 'jefatura' && <span>Código {txt(obra, 'ID')}</span>}
          {matriz && <span>Casa matriz</span>}
          {universo === 'feds' && txt(obra, 'Canal') && <span>{txt(obra, 'Canal')}</span>}
          <span>{[txt(obra, 'Dirección'), txt(obra, 'Comuna')].filter(Boolean).join(', ')}</span>
          {usuario.rol !== 'vendedor' && <span>{txt(obra, 'Vendedor')}</span>}
        </div>
        {posicion && txt(obra, 'Latitud') && (
          <p className="dist-ficha">A {formatoDistancia(distanciaMetros(posicion, { lat: Number(txt(obra, 'Latitud')), lng: Number(txt(obra, 'Longitud')) }))} de ti</p>
        )}
        <p className={`fresh ${claseDias(d)}`} style={{ margin: '6px 0 12px' }}>
          {d === null ? 'Nunca se ha actualizado' : `Última actualización: ${textoDias(d).toLowerCase()}`}
        </p>
      </div>

      <div className="sheet">
        {esObra && (
          <div className="q">
            <p className="q-title">¿En qué etapa está la obra?</p>
            <BarraEtapas estado={txt(datos, 'Estado de Obra')} onCambio={v => set('Estado de Obra', v)} />
          </div>
        )}
        <div className="q">
          <p className="q-title">¿Nos compran?</p>
          <Chips etiqueta="¿Nos compran?" opciones={['Sí', 'No']} valor={txt(datos, 'Les Vendemos?')} onCambio={v => set('Les Vendemos?', v)} />
        </div>
        <div className="q">
          <p className="q-title">Ubicación</p>
          <label className="field"><span>Dirección</span>
            <input className="input" value={crudo(datos, 'Dirección')} placeholder="Calle y número" onChange={e => set('Dirección', e.target.value)} /></label>
          <label className="field" htmlFor="ficha-comuna"><span>Comuna {txt(datos, 'Región') && <small>{txt(datos, 'Región')}</small>}</span></label>
          <CampoComuna id="ficha-comuna" comuna={txt(obra, 'Comuna')} onElegir={(c, r) => setDatos(x => ({ ...x, 'Comuna': c, 'Región': r || txt(x, 'Región') }))} />
          {(cambios['Dirección'] !== undefined || cambios['Comuna'] !== undefined) && cambios['Latitud'] === undefined && (
            <p className="auto-note">Al guardar, la obra se vuelve a ubicar en el mapa con la nueva dirección.</p>
          )}
          <MarcarEnObra datos={datos} esObra={esObra} onMarcar={p => {
            setDatos(d => ({ ...d, ...conPosicion(p) }));
            avisar(`Ubicación marcada (precisión ${p.precision} m). Guarda para confirmarla.`, p.precision > 100);
          }} />
        </div>
        <div className="q">
          <label className="field">
            <span>Próximos pasos</span>
            <textarea className="textarea" value={crudo(datos, 'Próximos Pasos')} placeholder="Qué quedó pendiente y para cuándo"
              onChange={e => set('Próximos Pasos', e.target.value)} />
          </label>
          <label className="field">
            <span>Contacto <small>nombre, cargo, teléfono o correo</small></span>
            <textarea className="textarea" value={crudo(datos, 'Contacto')} onChange={e => set('Contacto', e.target.value)} />
          </label>
        </div>
        {esObra && <CasaMatrizObra key={txt(cuenta, 'ID') + txt(cuenta, 'Última Actualización')} obra={obra} cuenta={cuenta} onCuenta={onCuenta} avisar={avisar} />}
        <details className="more">
          <summary>{esObra ? 'Datos de la obra' : matriz ? 'Datos de la casa matriz' : 'Datos del punto de venta'}</summary>
          <label className="field"><span>{esObra ? 'Nombre de la obra' : matriz ? 'Nombre' : 'Nombre del punto de venta'}</span>
            <input className="input" value={crudo(datos, 'Obra / PDV')} onChange={e => set('Obra / PDV', e.target.value)} /></label>
          <label className="field"><span>RUT de la empresa</span>
            <input className="input" value={crudo(datos, 'Rut Empresa')} onChange={e => set('Rut Empresa', e.target.value)} /></label>
          {esObra && <>
            <div className="field"><span>Tipo de construcción</span>
              <Chips chico etiqueta="Tipo de construcción" opciones={tipoConstruccionOptions.filter(t => t !== 'No Aplica')}
                valor={txt(datos, 'Tipo Construcción')} onCambio={v => set('Tipo Construcción', v)} /></div>
            <label className="field"><span>N° de pisos / casas</span>
              <input className="input" inputMode="numeric" value={crudo(datos, 'Pisos')} onChange={e => set('Pisos', e.target.value)} /></label>
          </>}
          <label className="field"><span>Descripción</span>
            <textarea className="textarea" value={crudo(datos, 'Descripción de la obra o PDV')} onChange={e => set('Descripción de la obra o PDV', e.target.value)} /></label>
          {esObra && ACTORES.map(a => (
            <label key={a.k} className="field"><span>{a.k} <small>{a.ayuda}</small></span>
              <input className="input" value={crudo(datos, a.k)} onChange={e => set(a.k, e.target.value)} /></label>
          ))}
          {txt(obra, 'Acciones Última Reunion') && (
            <p className="q-help">Acciones de la última reunión: {txt(obra, 'Acciones Última Reunion')}</p>
          )}
        </details>
      </div>

      <div className="dock">
        <div className="dock-inner">
          <span className="dock-note">{hayCambios ? `${Object.keys(cambios).length} cambio(s) sin guardar` : 'Sin cambios'}</span>
          <button className="btn btn-primary" onClick={guardar} disabled={guardando}>
            {guardando ? 'Guardando…' : hayCambios ? 'Guardar y registrar visita' : 'Registrar visita'}
          </button>
        </div>
      </div>
    </>
  );
}

// ---------- Pantalla 3: agregar al radar (3 pasos) ----------
// RUT chileno: 7 u 8 dígitos (con o sin puntos), guion opcional y dígito verificador.
const pareceRut = (v: string) => /^\d{1,2}\.?\d{3}\.?\d{3}-?[\dkK]$/.test(v.trim());
const nuevaVacia = (): Record<string, string> => ({
  'Empresa': '', 'Rut Empresa': '', 'Canal': '', 'Vendedor': '', 'Obra / PDV': '', 'Comuna': '', 'Región': '',
  'Dirección': '', 'Estado de Obra': '', 'Tipo Construcción': '', 'Les Vendemos?': '', 'Próximos Pasos': '',
  'Contacto': '', 'Pisos': '', 'Descripción de la obra o PDV': '', 'Mandante / Inmobiliaria': '', 'Arquitecto': '',
});

function NuevaObra({ usuario, universo, obras, clientes, textoInicial, onVolver, onCreada, avisar }: {
  usuario: Usuario; universo: Universo; obras: Obra[]; clientes: Cliente[]; textoInicial: string;
  onVolver: () => void; onCreada: (o: Obra) => void; avisar: (m: string, error?: boolean) => void;
}) {
  const [paso, setPaso] = useState(1);
  const [d, setD] = useState<Record<string, string>>(() => ({ ...nuevaVacia(), 'Empresa': textoInicial, 'Vendedor': usuario.rol === 'jefatura' ? '' : usuario.vendedor }));
  const [comunaTexto, setComunaTexto] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [creada, setCreada] = useState<Obra | null>(null);
  const [autoNota, setAutoNota] = useState('');
  const set = (k: string, v: string) => setD(x => ({ ...x, [k]: v }));
  const asignables = usuario.rol === 'jefatura' ? vendedorOptions : [usuario.vendedor, ...(usuario.equipo || [])];
  const matriz = false; // las casas matrices ya no se agregan aquí: se registran desde la ficha de una obra
  const esObra = universo === 'obras' && !matriz;
  const canales = universo === 'feds' ? canalesFeds : matriz ? canalesConstructora : canalesObras;
  const arriba = useRef<HTMLDivElement>(null);
  useEffect(() => { arriba.current?.scrollIntoView({ block: 'start' }); }, [paso]);

  // Empresas conocidas: las de la hoja Clientes y las de sus propias obras.
  const empresas = useMemo(() => {
    const m = new Map<string, string>();
    clientes.forEach(c => c.empresa && m.set(normalizar(c.empresa), `${c.empresa}|${c.rut || ''}`));
    obras.forEach(o => { const e = txt(o, 'Empresa'); if (e && !m.has(normalizar(e))) m.set(normalizar(e), `${e}|${txt(o, 'Rut Empresa')}`); });
    return [...m.values()].map(v => { const [label, rut] = v.split('|'); return { label, sub: rut ? `RUT ${rut}` : undefined, rut }; });
  }, [clientes, obras]);
  const sugerenciasEmpresa = useMemo(() => {
    const q = normalizar(d['Empresa']);
    return q.length < 2 ? [] : empresas.filter(e => normalizar(e.label).includes(q));
  }, [empresas, d]);
  const sugerenciasComuna = useMemo(() => {
    const q = normalizar(comunaTexto);
    return q.length < 2 ? [] : todasLasComunas.filter(c => normalizar(c.comuna).includes(q))
      .sort((a, b) => Number(!normalizar(a.comuna).startsWith(q)) - Number(!normalizar(b.comuna).startsWith(q)))
      .map(c => ({ label: c.comuna, sub: c.region }));
  }, [comunaTexto]);

  const elegirEmpresa = (label: string) => {
    const e = empresas.find(x => x.label === label);
    // El canal se copia de otras obras de la misma empresa, si existen.
    const otra = obras.find(o => normalizar(txt(o, 'Empresa')) === normalizar(label) && canales.includes(txt(o, 'Canal')));
    setD(x => ({ ...x, 'Empresa': label, 'Rut Empresa': e?.rut || x['Rut Empresa'], 'Canal': x['Canal'] || txt(otra, 'Canal') }));
    const notas = [otra && 'el tipo de cliente', e?.rut && 'el RUT (lo ves en Más detalles)'].filter(Boolean);
    setAutoNota(notas.length ? `Completamos ${notas.join(' y ')} con lo que ya está en el radar.` : '');
  };
  const elegirComuna = (comuna: string) => {
    setComunaTexto(comuna);
    setD(x => ({ ...x, 'Comuna': comuna, 'Región': regionDeComuna(comuna) }));
  };

  const paso1Listo = d['Empresa'].trim() && d['Canal'] && d['Vendedor'];
  const paso2Listo = d['Obra / PDV'].trim() && d['Comuna'] && d['Región'];

  const guardar = async () => {
    if (!paso1Listo) { setPaso(1); return; }
    if (!paso2Listo) { setPaso(2); return; }
    setGuardando(true);
    const data = { ...d };
    if (!esObra) {
      data['Estado de Obra'] = 'No Aplica'; data['Tipo Construcción'] = 'No Aplica';
      if (matriz) { data['Pisos'] = ''; data['Mandante / Inmobiliaria'] = ''; data['Arquitecto'] = ''; }
    }
    else if (!data['Estado de Obra']) data['Estado de Obra'] = 'Sin Información';
    try {
      const r = await postApi<Obra>({ action: 'createNewObra', data });
      if (r.status !== 'success' || !r.data) throw new Error(mensajeServidor(r.message));
      onCreada(r.data);
      setCreada(r.data);
    } catch (e) {
      avisar(e instanceof Error ? e.message : 'No se pudo agregar.', true);
    }
    setGuardando(false);
  };

  if (creada) {
    return (
      <div className="sheet done-box">
        <p>{universo === 'obras' ? 'Quedó agregada al radar' : 'Quedó agregado a FEDS'}</p>
        {usuario.rol === 'jefatura' && <span className="code">{txt(creada, 'ID')}</span>}
        <p style={{ color: 'var(--muted)' }}>{txt(creada, 'Obra / PDV')}, {txt(creada, 'Empresa')}</p>
        <div className="chips" style={{ justifyContent: 'center', marginTop: 16 }}>
          <button className="btn btn-primary" onClick={() => { setCreada(null); setPaso(1); setD({ ...nuevaVacia(), 'Vendedor': usuario.rol === 'jefatura' ? '' : usuario.vendedor }); setComunaTexto(''); setAutoNota(''); }}>Agregar otra</button>
          <button className="btn btn-ghost" onClick={onVolver}>{universo === 'obras' ? 'Volver a las obras' : 'Volver a los FEDS'}</button>
        </div>
      </div>
    );
  }

  return (
    <div ref={arriba}>
      <button className="btn-link back" onClick={onVolver}>‹ Cancelar</button>
      <h1 className="rc-title">{universo === 'feds' ? 'Agregar FEDS' : matriz ? 'Agregar casa matriz' : 'Agregar obra'}</h1>
      <p className="rc-sub">{universo === 'feds' ? 'Una ferretería, distribuidor, sub distribuidor o especialista (casa matriz o sucursal).'
        : matriz ? 'La oficina central de la constructora. Queda en el radar, pero no se cuenta como obra.' : 'Una obra nueva de una constructora.'}</p>
      <div className="steps" aria-label={`Paso ${paso} de 3`}>
        {['Empresa', 'Ubicación', 'Más detalles (opcional)'].map((s, i) => (
          <div key={s} className={i + 1 === paso ? 'now' : i + 1 < paso ? 'done' : ''}>{s}</div>
        ))}
      </div>

      {paso === 1 && (
        <div className="sheet">
          <div className="q">
            <label className="field" htmlFor="empresa"><span>Empresa</span></label>
            <Autocompletar id="empresa" valor={d['Empresa']} placeholder="Escribe el nombre de la empresa"
              onTexto={v => set('Empresa', v)} onElegir={o => elegirEmpresa(o.label)} opciones={sugerenciasEmpresa} />
            {autoNota && <p className="auto-note">{autoNota}</p>}
          </div>
          <div className="q">
            <p className="q-title">¿Qué tipo de cliente es?</p>
            <Chips etiqueta="Canal" opciones={canales} valor={d['Canal']} onCambio={v => set('Canal', v)} />
          </div>
          {usuario.rol !== 'vendedor' && (
            <div className="q">
              <p className="q-title">¿A quién se asigna?</p>
              <Chips etiqueta="Vendedor" opciones={asignables} valor={d['Vendedor']} onCambio={v => set('Vendedor', v)} />
            </div>
          )}
        </div>
      )}

      {paso === 2 && (
        <div className="sheet">
          <div className="q">
            <label className="field"><span>{esObra ? 'Nombre de la obra' : matriz ? 'Nombre' : 'Nombre del punto de venta'}</span>
              <input className="input" value={d['Obra / PDV']} autoFocus
                placeholder={esObra ? 'Ej.: Edificio Los Almendros' : 'Ej.: Casa matriz, Sucursal Maipú'}
                onChange={e => set('Obra / PDV', e.target.value)} /></label>
            <label className="field" htmlFor="comuna"><span>Comuna</span></label>
            <Autocompletar id="comuna" valor={comunaTexto} placeholder="Escribe la comuna"
              onTexto={v => { setComunaTexto(v); setD(x => ({ ...x, 'Comuna': '', 'Región': '' })); }}
              onElegir={o => elegirComuna(o.label)} opciones={sugerenciasComuna} />
            {d['Región'] && <p className="auto-note">Región: {d['Región']}</p>}
            <label className="field" style={{ marginTop: 14 }}><span>Dirección</span>
              <input className="input" value={d['Dirección']} placeholder="Calle y número" onChange={e => set('Dirección', e.target.value)} /></label>
            <MarcarEnObra datos={d} esObra={esObra} onMarcar={p => { setD(x => ({ ...x, ...conPosicion(p) })); avisar(`Ubicación marcada (precisión ${p.precision} m).`, p.precision > 100); }} />
          </div>
          {esObra && (
            <div className="q">
              <p className="q-title">¿En qué etapa está?</p>
              <BarraEtapas estado={d['Estado de Obra']} onCambio={v => set('Estado de Obra', v)} />
            </div>
          )}
        </div>
      )}

      {paso === 3 && (
        <div className="sheet">
          <p className="opcional-nota">Todo lo de este paso es opcional. Puedes agregar al radar ahora y completarlo después.</p>
          <div className="q">
            <label className="field"><span>RUT de la empresa <small>dato legal, necesario para venderle</small></span>
              <input className="input" value={d['Rut Empresa']} placeholder="76.123.456-7" inputMode="text"
                onChange={e => set('Rut Empresa', e.target.value)} /></label>
            {d['Rut Empresa'].trim() && !pareceRut(d['Rut Empresa']) && (
              <p className="auto-note aviso">No parece un RUT. Debe ser como 76.123.456-7.</p>
            )}
          </div>
          <div className="q">
            <p className="q-title">¿Nos compran?</p>
            <Chips etiqueta="¿Nos compran?" opciones={['Sí', 'No']} valor={d['Les Vendemos?']} onCambio={v => set('Les Vendemos?', v)} />
          </div>
          {esObra && (
            <div className="q">
              <p className="q-title">Tipo de construcción</p>
              <Chips chico etiqueta="Tipo de construcción" opciones={tipoConstruccionOptions.filter(t => t !== 'No Aplica')}
                valor={d['Tipo Construcción']} onCambio={v => set('Tipo Construcción', v)} />
              <label className="field" style={{ marginTop: 14 }}><span>N° de pisos / casas</span>
                <input className="input" inputMode="numeric" value={d['Pisos']} onChange={e => set('Pisos', e.target.value)} /></label>
              {ACTORES.map(x => (
                <label key={x.k} className="field" style={{ marginTop: 14 }}><span>{x.k} <small>{x.ayuda}</small></span>
                  <input className="input" value={d[x.k] || ''} onChange={e => set(x.k, e.target.value)} /></label>
              ))}
            </div>
          )}
          <div className="q">
            <label className="field"><span>Contacto <small>nombre, cargo, teléfono o correo</small></span>
              <textarea className="textarea" value={d['Contacto']} onChange={e => set('Contacto', e.target.value)} /></label>
            <label className="field"><span>Próximos pasos</span>
              <textarea className="textarea" value={d['Próximos Pasos']} placeholder="Qué quedó pendiente y para cuándo" onChange={e => set('Próximos Pasos', e.target.value)} /></label>
            <label className="field"><span>Descripción</span>
              <textarea className="textarea" value={d['Descripción de la obra o PDV']} onChange={e => set('Descripción de la obra o PDV', e.target.value)} /></label>
          </div>
        </div>
      )}

      <div className="dock">
        <div className="dock-inner">
          {paso > 1
            ? <button className="btn btn-ghost" onClick={() => setPaso(p => p - 1)}>Atrás</button>
            : <span className="dock-note">Paso 1 de 3</span>}
          {paso === 1 && <button className="btn btn-dark" disabled={!paso1Listo} onClick={() => setPaso(2)}>Siguiente</button>}
          {paso === 2 && <button className="btn btn-dark" disabled={!paso2Listo} onClick={() => setPaso(3)}>Siguiente</button>}
          {paso === 3 && <button className="btn btn-primary" disabled={guardando} onClick={guardar}>{guardando ? 'Agregando…' : 'Agregar al radar'}</button>}
        </div>
      </div>
    </div>
  );
}

// ---------- Inicio: elegir radar ----------
function ElegirRadar({ usuario, cuenta, cargando, onElegir }: {
  usuario: Usuario; cuenta: Record<Universo | 'matriz', number>; cargando: boolean; onElegir: (u: Universo) => void;
}) {
  const propio = usuario.rol === 'vendedor';
  const opciones: { u: Universo; t: string; d: string }[] = [
    { u: 'obras', t: 'Radar de Obras', d: 'Constructoras y sus obras: etapa, avance y próximos pasos.' },
    { u: 'feds', t: 'FEDS', d: 'Ferreterías, distribuidores, especialistas y sub distribuidores para visitar.' },
  ];
  return (
    <>
      <h1 className="rc-title">Hola, {usuario.vendedor.split(' ')[0]}</h1>
      <p className="rc-sub">¿Qué quieres revisar?</p>
      <div className="universos">
        {opciones.map(o => (
          <button key={o.u} className="universo" onClick={() => onElegir(o.u)}>
            <span className="universo-t">{o.t}</span>
            <span className="universo-d">{o.d}</span>
            <span className="universo-n">{cargando ? 'Cargando…' : o.u === 'obras'
              ? `${cuenta.obras} obras ${propio ? 'en tu cartera' : 'en total'}${cuenta.matriz ? ` · ${cuenta.matriz} casas matrices con gestión` : ''}`
              : `${cuenta.feds} ${propio ? 'en tu cartera' : 'en total'}`}</span>
          </button>
        ))}
      </div>
    </>
  );
}

// ---------- Radar: estado compartido entre pantallas ----------
function Radar({ usuario }: { usuario: Usuario }) {
  // Cada persona ve solo su propio punto en el mapa; la ubicación no sale del teléfono.
  const ubic = useUbicacion();
  const [obras, setObras] = useState<Obra[]>([]);
  const [cuentasApi, setCuentasApi] = useState<Obra[]>([]);
  const [clientes, setClientes] = useState<Cliente[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [universo, setUniverso] = useState<Universo | null>(null);
  const [vista, setVista] = useState<{ tipo: 'lista' } | { tipo: 'obra'; id: string } | { tipo: 'nueva'; texto: string }>({ tipo: 'lista' });
  // Las casas matrices de constructoras no son obras: no van en listas, mapa ni contadores.
  // Vienen de la hoja Cuentas (y, por si alguna quedó en Carteras, también de ahí).
  const cuentas = useMemo(() => {
    const m = new Map<string, Obra>();
    obras.filter(casaMatriz).forEach(c => m.set(txt(c, 'ID'), c));
    cuentasApi.forEach(c => m.set(txt(c, 'ID'), c));
    return [...m.values()];
  }, [obras, cuentasApi]);
  const cuentaPorCliente = useMemo(() => {
    const m = new Map<string, Obra>();
    cuentas.forEach(c => clavesCliente(txt(c, 'Rut Empresa'), txt(c, 'Empresa')).forEach(k => { if (!m.has(k)) m.set(k, c); }));
    return m;
  }, [cuentas]);
  const cuentaDe = (o: Obra) => {
    for (const k of clavesCliente(txt(o, 'Rut Empresa'), txt(o, 'Empresa'))) { const c = cuentaPorCliente.get(k); if (c) return c; }
    return null;
  };
  const delUniverso = useMemo(() => universo ? obras.filter(o => !casaMatriz(o) && universoObra(o) === universo) : [], [obras, universo]);
  const cuenta = useMemo(() => {
    const c = { obras: 0, feds: 0, matriz: cuentas.filter(conGestion).length };
    for (const o of obras) if (!casaMatriz(o)) c[universoObra(o)]++;
    return c;
  }, [obras, cuentas]);
  const [toast, setToast] = useState<{ m: string; error?: boolean } | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const r = await postApi<Obra[]>({ action: 'getAllData' });
        if (r.status !== 'success') throw new Error(mensajeServidor(r.message));
        setObras(r.data || []);
        // Las casas matrices llegan aparte; si el servidor aún no lo sabe hacer, se sigue sin ellas.
        postApi<Obra[]>({ action: 'getCuentas' }).then(c => { if (c.status === 'success') setCuentasApi(c.data || []); }).catch(() => {});
      } catch (e) {
        setError(e instanceof Error ? `No se pudieron cargar las obras: ${e.message}` : 'No se pudieron cargar las obras.');
      }
      setCargando(false);
    })();
    postApi<Cliente[]>({ action: 'getClientList' }).then(r => { if (r.status === 'success') setClientes(r.data || []); }).catch(() => {});
  }, []);

  useEffect(() => { window.scrollTo(0, 0); }, [vista.tipo, universo]);
  const avisar = (m: string, err?: boolean) => { setToast({ m, error: err }); setTimeout(() => setToast(null), err ? 7000 : 3500); };
  const obraAbierta = vista.tipo === 'obra' ? obras.find(o => txt(o, 'ID') === vista.id) : null;

  return (
    <>
      {!ubic.aceptado && (
        <div className="aviso-ubic" role="region" aria-label="Aviso de ubicación">
          <p><strong>El radar usa tu ubicación</strong> solo para mostrarte dónde estás en el mapa. Se queda en tu teléfono: no se guarda y nadie más la ve.</p>
          <button className="btn btn-dark btn-small" onClick={ubic.aceptar}>Entendido, activar</button>
        </div>
      )}
      {!universo && (
        <ElegirRadar usuario={usuario} cuenta={cuenta} cargando={cargando} onElegir={u => { setUniverso(u); setVista({ tipo: 'lista' }); }} />
      )}
      {universo && vista.tipo === 'lista' && (
        <MisObras usuario={usuario} universo={universo} obras={delUniverso} cuentas={cuentas} onUniverso={setUniverso} cargando={cargando} error={error} posicion={ubic.posicion}
          onAbrir={o => setVista({ tipo: 'obra', id: txt(o, 'ID') })} onNueva={t => setVista({ tipo: 'nueva', texto: t })} />
      )}
      {universo && vista.tipo === 'obra' && obraAbierta && (
        <FichaObra universo={universo} key={txt(obraAbierta, 'ID') + txt(obraAbierta, 'Última Actualización')} usuario={usuario} obra={obraAbierta} avisar={avisar}
          posicion={ubic.posicion} cuenta={cuentaDe(obraAbierta)}
          onCuenta={c => setCuentasApi(prev => [...prev.filter(x => txt(x, 'ID') !== txt(c, 'ID')), c])}
          onVolver={() => setVista({ tipo: 'lista' })}
          onGuardada={o => setObras(prev => prev.map(x => txt(x, 'ID') === txt(o, 'ID') ? o : x))} />
      )}
      {universo && vista.tipo === 'nueva' && (
        <NuevaObra universo={universo} usuario={usuario} obras={delUniverso} clientes={clientes} textoInicial={vista.texto} avisar={avisar}
          onVolver={() => setVista({ tipo: 'lista' })} onCreada={o => setObras(prev => [...prev, o])} />
      )}
      {toast && <div className={`toast${toast.error ? ' error' : ''}`} role="status">{toast.m}</div>}
    </>
  );
}

// ---------- Sesión ----------
export default function App() {
  const [estado, setEstado] = useState<'cargando' | 'fuera' | 'dentro'>('cargando');
  const [usuario, setUsuario] = useState<Usuario | null>(null);
  const [aviso, setAviso] = useState('');

  useEffect(() => onAuthStateChanged(auth, async (user) => {
    if (!user) { setUsuario(null); setEstado('fuera'); return; }
    setEstado('cargando');
    try {
      const r = await postApi<Usuario>({ action: 'whoami' });
      if (r.status === 'success' && r.data && r.data.vendedor) {
        setAviso(''); setUsuario(r.data); setEstado('dentro');
      } else {
        setAviso(r.status === 'success' ? 'Tu cuenta aún no está habilitada en el radar. Pide a jefatura que te agregue.' : mensajeServidor(r.message));
        await signOut(auth);
      }
    } catch (e) {
      setAviso(`No se pudo conectar con el radar (${e instanceof Error ? e.message : 'error desconocido'}). Intenta de nuevo en unos segundos.`);
      await signOut(auth);
    }
  }), []);

  if (estado === 'fuera') return <Login aviso={aviso} />;

  return (
    <>
      <header className="rc-top">
        <div className="rc-top-inner">
          <div className="marcas"><img src="/logo-natstone-h.png" alt="Natstone" className="m-nat" /><span className="m-sep" aria-hidden="true" /><img src="/logo-pietra.png" alt="Pietra" className="m-pie" /></div>
          {usuario && (
            <div className="rc-who">
              <span><strong>{usuario.vendedor}</strong><span className="rol">{usuario.rol === 'jefatura' ? 'Jefatura' : usuario.rol === 'jefe zonal' ? 'Jefe zonal' : 'Radar Comercial'}</span></span>
              <button className="btn btn-ghost btn-small" onClick={() => signOut(auth)}>Salir</button>
            </div>
          )}
        </div>
      </header>
      <main className="rc-main">
        {estado === 'cargando' && <div className="loading">Cargando…</div>}
        {estado === 'dentro' && usuario && <Radar key={usuario.correo} usuario={usuario} />}
      </main>
    </>
  );
}
