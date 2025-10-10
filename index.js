#!/usr/bin/env node
/**
 * Extrae y procesa logs de Google Cloud
 * Genera un JSON limpio con timestamp y textPayload
 */

const fs = require('fs');
const path = require('path');

// Configuración
const CONFIG = {
  logsDir: './logs',
  outputDir: './output',
  timestampField: 'timestamp',
  fallbackTimestamp: 'receiveTimestamp',
  stripAnsi: true,
  includeMetadata: false
};

// Expresión regular para códigos ANSI
const ANSI_RE = /\x1B\[[0-?]*[ -\/]*[@-~]/g;

/**
 * Limpia el texto de códigos ANSI y caracteres de control
 */
function sanitizeText(text) {
  if (typeof text !== 'string') {
    text = String(text ?? '');
  }
  
  if (CONFIG.stripAnsi) {
    text = text.replace(ANSI_RE, '');
  }
  
  // Limpiar espacios excesivos
  text = text.trim();
  
  return text;
}

/**
 * Extrae la información relevante de un log entry
 */
function extractLogEntry(entry) {
  if (!entry || typeof entry !== 'object') {
    return null;
  }
  
  // Solo procesar entradas que tengan textPayload
  if (!Object.prototype.hasOwnProperty.call(entry, 'textPayload')) {
    return null;
  }
  
  const timestamp = entry[CONFIG.timestampField] || 
                   entry[CONFIG.fallbackTimestamp] || 
                   new Date().toISOString();
  
  const textPayload = sanitizeText(entry.textPayload);
  
  // Filtrar logs vacíos o irrelevantes
  if (!textPayload || textPayload.length === 0) {
    return null;
  }
  
  const logEntry = {
    timestamp,
    message: textPayload
  };
  
  // Opcionalmente incluir metadata adicional
  if (CONFIG.includeMetadata && entry.resource) {
    logEntry.metadata = {
      service: entry.resource.labels?.service_name,
      revision: entry.resource.labels?.revision_name,
      location: entry.resource.labels?.location
    };
  }
  
  return logEntry;
}

/**
 * Procesa un archivo de logs
 */
async function processLogFile(filePath) {
  console.log(`📖 Procesando: ${path.basename(filePath)}`);
  
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    
    if (!content.trim()) {
      console.log('⚠️  Archivo vacío');
      return [];
    }
    
    let entries = [];
    
    // Intentar parsear como JSON array
    try {
      const parsed = JSON.parse(content);
      if (Array.isArray(parsed)) {
        entries = parsed;
      } else {
        entries = [parsed];
      }
    } catch (jsonError) {
      // Intentar como NDJSON (una línea por objeto JSON)
      const lines = content.split(/\r?\n/);
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          entries.push(JSON.parse(line));
        } catch (lineError) {
          console.error(`⚠️  Error parseando línea: ${lineError.message}`);
        }
      }
    }
    
    console.log(`📊 Entradas encontradas: ${entries.length}`);
    
    // Extraer y filtrar logs
    const processedLogs = entries
      .map(extractLogEntry)
      .filter(log => log !== null);
    
    console.log(`✅ Logs procesados: ${processedLogs.length}`);
    
    return processedLogs;
    
  } catch (error) {
    console.error(`❌ Error procesando archivo: ${error.message}`);
    throw error;
  }
}

/**
 * Convierte array de logs a objeto con timestamp como clave
 */
function convertToTimestampMap(logs) {
  const logMap = {};
  
  logs.forEach((log, index) => {
    // Usar timestamp como clave, agregar índice si hay duplicados
    let key = log.timestamp;
    
    // Si la clave ya existe, agregar sufijo incremental
    let counter = 1;
    let originalKey = key;
    while (logMap.hasOwnProperty(key)) {
      key = `${originalKey}_${counter}`;
      counter++;
    }
    
    logMap[key] = log.message;
  });
  
  return logMap;
}

/**
 * Guarda los logs procesados en un archivo JSON
 */
function saveProcessedLogs(logs, outputPath) {
  try {
    // Asegurar que el directorio de salida exista
    const outputDir = path.dirname(outputPath);
    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }
    
    // Convertir a formato timestamp -> mensaje
    const logMap = convertToTimestampMap(logs);
    
    // Guardar con formato legible
    fs.writeFileSync(
      outputPath, 
      JSON.stringify(logMap, null, 2),
      'utf8'
    );
    
    console.log(`💾 Guardado en: ${outputPath}`);
    console.log(`📈 Total de logs: ${Object.keys(logMap).length}`);
    
    // Estadísticas
    const fileSize = fs.statSync(outputPath).size;
    const fileSizeMB = (fileSize / 1024 / 1024).toFixed(2);
    console.log(`📦 Tamaño del archivo: ${fileSizeMB} MB`);
    
  } catch (error) {
    console.error(`❌ Error guardando archivo: ${error.message}`);
    throw error;
  }
}

/**
 * Función principal
 */
async function main() {
  console.log('🚀 Iniciando extractor de logs...\n');
  
  try {
    // Verificar que exista el directorio de logs
    if (!fs.existsSync(CONFIG.logsDir)) {
      throw new Error(`No se encontró el directorio: ${CONFIG.logsDir}`);
    }
    
    // Leer todos los archivos JSON del directorio
    const files = fs.readdirSync(CONFIG.logsDir)
      .filter(file => file.endsWith('.json'))
      .map(file => path.join(CONFIG.logsDir, file));
    
    if (files.length === 0) {
      throw new Error('No se encontraron archivos JSON en el directorio de logs');
    }
    
    console.log(`📁 Archivos encontrados: ${files.length}\n`);
    
    let allLogs = [];
    
    // Procesar cada archivo
    for (const file of files) {
      const logs = await processLogFile(file);
      allLogs = allLogs.concat(logs);
      console.log('');
    }
    
    // Ordenar por timestamp
    allLogs.sort((a, b) => {
      return new Date(a.timestamp) - new Date(b.timestamp);
    });
    
    // Generar nombre de archivo de salida
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('T')[0];
    const outputFileName = `processed-logs-${timestamp}.json`;
    const outputPath = path.join(CONFIG.outputDir, outputFileName);
    
    // Guardar resultado
    saveProcessedLogs(allLogs, outputPath);
    
    console.log('\n✨ Proceso completado exitosamente!');
    
  } catch (error) {
    console.error('\n💥 Error fatal:', error.message);
    process.exit(1);
  }
}

// Ejecutar
main().catch(err => {
  console.error('Error no capturado:', err);
  process.exit(1);
});
