// Menú "✨ Herramientas" > "Mover Datos a Consolidado" (hoy "Carteras").
// Pasa a Carteras las filas de "Asignables" que ya tienen un vendedor real.
// Arreglo: antes copiaba la fila por posición y, como las dos hojas no tienen las mismas columnas
// (No Asignadas tiene "Observaciones de Compra" y "M²"), las filas llegaban corridas
// (la dirección en RUT, el RUT en Acciones...). Ahora copia por nombre de columna.
// También compara el AID con la columna AID de Consolidado (antes miraba Monto Presupuesto).
function moverNoAsignadasAConsolidado() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const baseSheet = hojaAsignables_(ss);
  const consolidadoSheet = hojaCarteras_(ss);
  const ui = SpreadsheetApp.getUi();

  const encCon = consolidadoSheet.getRange(1, 1, 1, consolidadoSheet.getLastColumn()).getValues()[0].map(String);
  const encBase = baseSheet.getRange(1, 1, 1, baseSheet.getLastColumn()).getValues()[0].map(String);
  const cCon = n => encCon.indexOf(n), cBase = n => encBase.indexOf(n);

  // --- Cargar datos existentes en Carteras ---
  const lastRowCon = consolidadoSheet.getLastRow();
  const dataCon = (lastRowCon > 1)
    ? consolidadoSheet.getRange(2, 1, lastRowCon - 1, consolidadoSheet.getLastColumn()).getValues()
    : [];

  const existingAIDs = new Set();
  const existingDirecciones = new Set();
  dataCon.forEach(row => {
    const direccion = row[cCon('Dirección')];
    const aid = row[cCon('AID')];
    if (aid) existingAIDs.add(String(aid));
    if (direccion) existingDirecciones.add(direccion);
  });

  // --- El ID más alto de toda la base (Carteras, Cuentas, Asignables y Desecho) ---
  let nextID = maxNumeroId_(ss);

  // Última fila con código en Carteras (las filas vacías de más abajo no cuentan).
  let ultimaCon = dataCon.length;
  while (ultimaCon > 0 && !String(dataCon[ultimaCon - 1][0]).trim()) ultimaCon--;

  // --- Cargar datos de Asignables ---
  const lastRowBase = baseSheet.getLastRow();
  if (lastRowBase < 2) {
    ui.alert('La hoja "Asignables" no tiene datos.');
    return;
  }
  const dataBase = baseSheet.getRange(2, 1, lastRowBase - 1, baseSheet.getLastColumn()).getValues();

  const rowsToMove = [];
  const rowsToCuentas = []; // casas matrices de constructoras: van a la hoja Cuentas
  const rowsToKeep = [];
  dataBase.forEach(row => {
    const vendedor = row[cBase('Vendedor')];
    const estado = row[cBase('Estado de Obra')];
    const estadoX = row[23];             // Columna X (se mantiene la regla original)
    const direccion = row[cBase('Dirección')];
    const aid = row[cBase('AID')];

    const esDuplicado = (aid && existingAIDs.has(String(aid))) ||
                        (direccion && existingDirecciones.has(direccion));

    // Solo pasan las que tienen un vendedor real: "Asignable", "Sin Cobertura" y vacío se quedan;
    // "No Asignable" (y los nombres antiguos) se van a Desecho con el paso diario.
    const sinVendedorReal = ['', 'asignable', 'sin cobertura', 'no asignable', 'sin asignacion', 'sin asignar', 'desechada'];
    const cumpleCondicion =
      sinVendedorReal.indexOf(normalizarTexto(vendedor)) === -1 &&
      estado !== 'Terminada' &&
      estado !== 'Repetida' &&
      estadoX !== 'Desechada/Terminada' &&
      !esDuplicado;

    if (cumpleCondicion && esCasaMatrizFila_(row[cBase('Obra / PDV')], estado, row[cBase('Canal')])) rowsToCuentas.push(row);
    else if (cumpleCondicion) rowsToMove.push(row);
    else rowsToKeep.push(row);
  });

  if (rowsToCuentas.length > 0) {
    const hojaCu = hojaCuentas_(ss);
    const encCu = hojaCu.getRange(1, 1, 1, hojaCu.getLastColumn()).getValues()[0].map(String);
    let anchoCu = encCu.length;
    while (anchoCu > 0 && !encCu[anchoCu - 1]) anchoCu--;
    const filasCu = rowsToCuentas.map(row => {
      const f = filaParaConsolidado_(row, encBase, encCu).slice(0, anchoCu);
      nextID++;
      f[0] = 'c' + nextID;
      const orden = encCu.indexOf('Orden');
      if (orden !== -1 && orden < anchoCu) f[orden] = '';
      return f;
    });
    const ultimaCu = valoresHoja_(hojaCu).length;
    if (ultimaCu + filasCu.length > hojaCu.getMaxRows()) hojaCu.insertRowsAfter(hojaCu.getMaxRows(), filasCu.length + 50);
    hojaCu.getRange(ultimaCu + 1, 1, filasCu.length, anchoCu).setValues(filasCu);
  }

  if (rowsToMove.length > 0 || rowsToCuentas.length > 0) {
    // Convertir cada fila a las columnas de Carteras, con código nuevo.
    let ancho = encCon.length;
    while (ancho > 0 && !encCon[ancho - 1]) ancho--;
    const filas = rowsToMove.map(row => {
      const f = filaParaConsolidado_(row, encBase, encCon).slice(0, ancho);
      nextID++;
      f[0] = 'c' + nextID;
      const orden = cCon('Orden');
      if (orden !== -1 && orden < ancho) f[orden] = '';
      return f;
    });
    if (filas.length) consolidadoSheet.getRange(ultimaCon + 2, 1, filas.length, ancho).setValues(filas);

    // Limpiar "Asignables" y reescribir las que quedan.
    baseSheet.getRange(2, 1, lastRowBase - 1, baseSheet.getLastColumn()).clearContent();
    SpreadsheetApp.flush();
    Utilities.sleep(500);
    if (rowsToKeep.length > 0) {
      baseSheet.getRange(2, 1, rowsToKeep.length, rowsToKeep[0].length).setValues(rowsToKeep);
    }

    ui.alert(`${rowsToMove.length} fila(s) movidas a "Carteras"` + (rowsToCuentas.length ? ` y ${rowsToCuentas.length} casa(s) matriz a "Cuentas".` : '.'));
  } else {
    ui.alert('No hay filas que cumplan las condiciones para ser movidas.');
  }
}
