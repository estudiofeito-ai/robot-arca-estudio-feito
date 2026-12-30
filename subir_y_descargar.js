const { chromium } = require('playwright');
const { google } = require('googleapis');
const fs = require('fs');
const path = require('path');
const { parse } = require('csv-parse/sync');

const CARPETA_LOCAL = path.join(__dirname, 'tmp_csv');
const FOLDER_ID = process.env.DRIVE_FOLDER_ID || '1A6pOoIrBdWDL1npedgVqbuR1llzRZWbY';
const MESES_ATRAS = parseInt(process.env.MESES_ATRAS || '12', 10);

function obtenerRangoFechas() {
  const hoy = new Date();
  const desde = new Date(hoy.getFullYear(), hoy.getMonth() - (MESES_ATRAS - 1), 1);
  const fmt = d => String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear();
  return fmt(desde) + ' - ' + fmt(hoy);
}

async function subirArchivoDrive(drive, rutaLocal, nombreArchivo) {
  const res = await drive.files.create({
    requestBody: {
      name: nombreArchivo,
      parents: [FOLDER_ID],
      mimeType: 'text/csv'
    },
    media: {
      mimeType: 'text/csv',
      body: fs.createReadStream(rutaLocal)
    },
    fields: 'id, name'
  });
  console.log('Subido a Drive:', res.data.name);
}

async function ejecutar() {
  if (!fs.existsSync('service_account.json')) {
    throw new Error('Falta service_account.json en el secreto de GitHub.');
  }
  if (!fs.existsSync('credenciales.csv')) {
    throw new Error('Falta credenciales.csv en el secreto de GitHub.');
  }
  fs.mkdirSync(CARPETA_LOCAL, { recursive: true });

  const auth = new google.auth.GoogleAuth({
    keyFile: 'service_account.json',
    scopes: ['https://www.googleapis.com/auth/drive.file']
  });
  const drive = google.drive({ version: 'v3', auth });

  const rawCsv = fs.readFileSync('credenciales.csv', 'utf-8');
  const registros = parse(rawCsv, { columns: true, delimiter: ';', skip_empty_lines: true });
  const activos = registros.filter(r => String(r.ACTIVO).trim().toUpperCase() === 'SI' && r.CLAVE_FISCAL && !r.CLAVE_FISCAL.startsWith('PONER_'));

  if (activos.length === 0) {
    console.log('No hay clientes activos con clave cargada para probar.');
    return;
  }

  const rango = obtenerRangoFechas();
  console.log('Periodo de consulta:', rango);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();

  try {
    for (const cli of activos) {
      console.log('Consultando CUIT:', cli.CUIT_CONTRIBUYENTE);
      await page.goto('https://auth.afip.gob.ar/contribuyente_/login.xhtml', { waitUntil: 'networkidle' });
      await page.fill('#F1\:username', String(cli.CUIT_LOGIN).trim());
      await page.click('#F1\:btnSiguiente');
      await page.waitForSelector('#F1\:password', { timeout: 15000 });
      await page.fill('#F1\:password', String(cli.CLAVE_FISCAL).trim());
      await page.click('#F1\:btnIngresar');
      await page.waitForTimeout(4000);

      // Nota: si ARCA pide 2FA o captcha en la nube, este paso requerira sesion delegada o ajuste manual.
      const nombrePrueba = `${cli.CUIT_CONTRIBUYENTE}_estado_sesion.txt`;
      const rutaPrueba = path.join(CARPETA_LOCAL, nombrePrueba);
      fs.writeFileSync(rutaPrueba, `Prueba ejecutada para ${cli.CUIT_CONTRIBUYENTE} en ${new Date().toISOString()}
URL actual: ${page.url()}
`);
      await subirArchivoDrive(drive, rutaPrueba, nombrePrueba);
    }
  } finally {
    await browser.close();
  }
}

ejecutar().catch(err => {
  console.error('Error:', err.message);
  process.exit(1);
});
