// =====================================================================
// CUENTAS (CASAS MATRICES)
// La casa matriz de una constructora no es una obra: no tiene etapas ni se le aplica producto.
// Vive en la hoja "Cuentas" (no en Carteras ni Asignables) para no inflar los conteos del radar.
// Una casa matriz se cuenta solo si tiene una gestión anotada en "Próximos Pasos".
// El vendedor ve la casa matriz dentro de la ficha de cada obra de esa constructora y desde ahí
// registra sus gestiones (editObra) o la crea si no existe (createCuenta).
// =====================================================================
const ID_PESTANA_CUENTAS = 1505070300;
const CANALES_CONSTRUCTORA = ['constructora pequena', 'constructora mediana', 'constructora grande', 'contratista'];

function hojaCuentas_(libro) { return pestana_(libro || SpreadsheetApp.openById(ID_HOJA_CONSOLIDADO), ID_PESTANA_CUENTAS); }

// ¿Es la casa matriz de una constructora? Canal de constructora y sin etapa de obra ("No Aplica"),
// o una fila que se llama "Casa Matriz". Las casas matrices de ferreterías y distribuidores
// siguen siendo puntos de venta (FEDS) y no entran aquí.
function esCasaMatrizFila_(obraPdv, estado, canal) {
  if (CANALES_CONSTRUCTORA.indexOf(normalizarTexto(canal)) === -1) return false;
  return normalizarTexto(estado) === 'no aplica' || normalizarTexto(obraPdv).indexOf('casa matriz') !== -1;
}

// Claves para reconocer al cliente: por RUT y por nombre (sin "S.A.", "Ltda", "Constructora", etc.).
function clavesCliente_(rut, empresa) {
  const k = [];
  const r = rutCliente_(rut);
  if (r) k.push('r:' + r);
  const n = nombreCliente_(empresa);
  if (n) k.push('n:' + n);
  return k;
}

// El número más alto usado en cualquier hoja de la base. El número del ID es único sin importar
// la letra, y una fila puede haberse movido a Cuentas, Asignables o Desecho: hay que mirarlas todas.
function maxNumeroId_(libro) {
  libro = libro || SpreadsheetApp.openById(ID_HOJA_CONSOLIDADO);
  let max = 0;
  [ID_PESTANA_CARTERAS, ID_PESTANA_CUENTAS, ID_PESTANA_ASIGNABLES, ID_PESTANA_DESECHO].forEach(id => {
    let hoja;
    try { hoja = pestana_(libro, id); } catch (e) { return; }
    if (hoja.getMaxRows() < 2) return;
    hoja.getRange(2, COL_ID, hoja.getMaxRows() - 1, 1).getValues().forEach(f => {
      const m = String(f[0]).trim().match(/^[A-Za-z]*(\d+)$/);
      if (m) max = Math.max(max, parseInt(m[1], 10));
    });
  });
  return max;
}

// Las casas matrices que la persona puede ver: jefatura todas; un vendedor (o jefe zonal) las de las
// constructoras de sus obras y las que tiene asignadas. Incluye las que aún queden en Carteras.
function getCuentas(usuario) {
  const libro = SpreadsheetApp.openById(ID_HOJA_CONSOLIDADO);
  const dc = valoresHoja_(hojaCarteras_(libro));
  const hc = dc[0];
  const C = n => hc.indexOf(n);
  const filas = [];
  const claves = new Set();
  dc.slice(1).forEach(f => {
    if (!String(f[COL_ID - 1]).trim()) return;
    if (!puedeVerFila_(f, C('Vendedor'), usuario)) return;
    if (esCasaMatrizFila_(f[C('Obra / PDV')], f[C('Estado de Obra')], f[C('Canal')])) filas.push(filaAObjeto_(hc, f));
    else clavesCliente_(f[C('Rut Empresa')], f[C('Empresa')]).forEach(k => claves.add(k));
  });
  const dk = valoresHoja_(hojaCuentas_(libro));
  const hk = dk[0];
  const K = n => hk.indexOf(n);
  dk.slice(1).forEach(f => {
    if (!String(f[COL_ID - 1]).trim()) return;
    const propia = puedeVerFila_(f, K('Vendedor'), usuario);
    const deSusObras = clavesCliente_(f[K('Rut Empresa')], f[K('Empresa')]).some(k => claves.has(k));
    if (propia || deSusObras) filas.push(filaAObjeto_(hk, f));
  });
  return filas;
}

// Un vendedor puede registrar gestiones en la casa matriz de una constructora a la que le atiende obras,
// aunque la cuenta esté a nombre de otro vendedor.
function puedeVerCuenta_(fila, encabezados, usuario) {
  if (puedeVerFila_(fila, encabezados.indexOf('Vendedor'), usuario)) return true;
  const propias = clavesCliente_(fila[encabezados.indexOf('Rut Empresa')], fila[encabezados.indexOf('Empresa')]);
  const dc = valoresHoja_(hojaCarteras_());
  const hc = dc[0];
  const C = n => hc.indexOf(n);
  return dc.slice(1).some(f => puedeVerFila_(f, C('Vendedor'), usuario) &&
    clavesCliente_(f[C('Rut Empresa')], f[C('Empresa')]).some(k => propias.indexOf(k) !== -1));
}

function createCuenta(data, usuario) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    return createCuentaSinLock_(data || {}, usuario);
  } finally {
    lock.releaseLock();
  }
}

function createCuentaSinLock_(data, usuario) {
  if (!String(data['Empresa'] || '').trim()) throw new Error('Falta la empresa.');
  if (usuario && !esJefatura_(usuario) && !estaEnAlcance_(data['Vendedor'], usuario)) data['Vendedor'] = usuario.vendedor;
  const libro = SpreadsheetApp.openById(ID_HOJA_CONSOLIDADO);
  const hoja = hojaCuentas_(libro);
  const todo = valoresHoja_(hoja);
  const enc = todo[0];
  const E = n => enc.indexOf(n);

  // Una sola casa matriz por constructora.
  const claves = clavesCliente_(data['Rut Empresa'], data['Empresa']);
  const existente = todo.slice(1).find(f => clavesCliente_(f[E('Rut Empresa')], f[E('Empresa')]).some(k => claves.indexOf(k) !== -1));
  if (existente) throw new Error('Esa constructora ya tiene casa matriz en el radar (' + existente[COL_ID - 1] + '). Recarga la app para verla.');

  const nuevoId = 'c' + (maxNumeroId_(libro) + 1);
  const ahora = new Date();
  const canal = CANALES_CONSTRUCTORA.indexOf(normalizarTexto(data['Canal'])) !== -1 ? data['Canal'] : 'Constructora Pequeña';
  const valores = {
    'ID': nuevoId, 'Obra / PDV': 'Casa Matriz', 'Canal': canal, 'Estado de Obra': 'No Aplica', 'Tipo Construcción': 'No Aplica',
    'Última Actualización': ahora, 'Historial de ejecutivos': data['Vendedor'] || '',
  };
  valores[COL_FECHA_INGRESO] = ahora;
  const fila = enc.map(h => {
    if (!h || h === 'Orden') return '';
    if (valores[h] !== undefined) return valores[h];
    return data[h] === undefined ? '' : data[h];
  });

  // Con filtro activo getLastRow() puede quedarse corto: se escribe después de la última fila con ID.
  const destino = todo.length + 1;
  if (destino > hoja.getMaxRows()) hoja.insertRowsAfter(hoja.getMaxRows(), 50);
  hoja.getRange(destino, 1, 1, fila.length).setValues([fila]);
  SpreadsheetApp.flush();
  if (String(hoja.getRange(destino, COL_ID).getValue()) !== nuevoId) {
    throw new Error('No se pudo guardar en la planilla. Intenta de nuevo y, si se repite, avisa a jefatura.');
  }
  try {
    libro.getSheetByName(NOMBRE_HOJA_REGISTRO).appendRow([
      nuevoId, data['Empresa'], 'Casa Matriz', usuario ? usuario.vendedor : (data['Vendedor'] || ''), ahora,
      data['Próximos Pasos'] || 'Creación de casa matriz', 'No Aplica',
    ]);
  } catch (e) { Logger.log('No se pudo escribir en el registro: ' + e); }
  return filaAObjeto_(enc, fila);
}
