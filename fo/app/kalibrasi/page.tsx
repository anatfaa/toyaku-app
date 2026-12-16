'use client'

import React, { useState, useEffect, useRef, useCallback } from 'react'
import mqtt, { MqttClient } from 'mqtt'
import { useRouter } from 'next/navigation'

interface CalibrationTelemetry {
  adc: number | null
  voltage: number | null
  rs: number | null
  ro: number | null
  ratio: number | null
  ppm: number | null
  calStatus: string
  calProgress: number
  vcc: number | null
  rload: number | null
  divider: number | null
  cleanAirFactor: number | null
  adcVref: number | null
  curveA: number | null
  curveB: number | null
  refAvailable: boolean
  hcho: number | null
  tvoc: number | null
  pm25: number | null
  pm10: number | null
  co: number | null
  co2: number | null
}

interface MqttLogItem {
  id: string
  topic: string
  payload: string
  timestamp: string
}

const CALIBRATION_TOPICS = [
  { dir: 'CMD', topic: 'awg/cmd/mq135/cal', desc: 'CAL (udara bersih), CAL_CO2 (ke CO2 ref), SHOW, CLEAR, RESET' },
  { dir: 'CMD', topic: 'awg/cmd/mq135/ro', desc: 'Set nilai Ro manual (kOhm)' },
  { dir: 'CMD', topic: 'awg/cmd/mq135/vcc', desc: 'Set VCC_SENSOR (V)' },
  { dir: 'CMD', topic: 'awg/cmd/mq135/rload', desc: 'Set RLOAD (kOhm)' },
  { dir: 'CMD', topic: 'awg/cmd/mq135/divider', desc: 'Set faktor pembagi tegangan' },
  { dir: 'CMD', topic: 'awg/cmd/mq135/clean_air_factor', desc: 'Set CLEAN_AIR_FACTOR (default 3.6)' },
  { dir: 'CMD', topic: 'awg/cmd/mq135/adc_vref', desc: 'Set ADC_VREF A0 Wemos (default 3.3V)' },
  { dir: 'CMD', topic: 'awg/cmd/mq135/curve_a', desc: 'Set koefisien a kurva CO2: a * (Rs/Ro)^b' },
  { dir: 'CMD', topic: 'awg/cmd/mq135/curve_b', desc: 'Set eksponen b kurva CO2: a * (Rs/Ro)^b' },
  { dir: 'CMD', topic: 'awg/cmd/mq135/ref', desc: 'Kirim 6 nilai pembanding: HCHO,TVOC,PM25,PM10,CO,CO2' },
  { dir: 'CMD', topic: 'awg/cmd/mq135/ref/<param>', desc: 'Set satuan: hcho, tvoc, pm25, pm10, co, co2' },
  { dir: 'CMD', topic: 'awg/cmd/mq135/clear_ref', desc: 'Hapus data alat pembanding' },
  { dir: 'CMD', topic: 'awg/cmd/mq135/show', desc: 'Minta Wemos publish ulang seluruh parameter' },
  { dir: 'CMD', topic: 'awg/cmd/mq135/measure', desc: 'Picu pembacaan & publish sensor langsung' },
  { dir: 'STAT', topic: 'awg/status/mq135/calibration', desc: 'Status kalibrasi: UNCALIBRATED, IDLE, CALIBRATING, DONE, FAILED' },
  { dir: 'STAT', topic: 'awg/status/mq135/cal_progress', desc: 'Progres kalibrasi 0–100%' },
  { dir: 'STAT', topic: 'awg/status/mq135/*', desc: 'Nilai aktif EEPROM: ro, vcc, rload, divider, clean_air_factor, adc_vref' },
]

function parseNumericPayload(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.toUpperCase() === 'NA' || trimmed === 'null') return null
  const num = parseFloat(trimmed)
  return Number.isFinite(num) ? num : null
}

function formatVal(val: number | null, decimals = 2): string {
  if (val === null || !Number.isFinite(val)) return 'NA'
  return val.toFixed(decimals)
}

export default function KalibrasiPage() {
  const router = useRouter()

  const [darkMode, setDarkMode] = useState(false)

  // Access control PIN
  const [isRestricted, setIsRestricted] = useState(false)
  const [isControlsUnlocked, setIsControlsUnlocked] = useState(false)
  const [isUnlockModalOpen, setIsUnlockModalOpen] = useState(false)
  const [unlockPinInput, setUnlockPinInput] = useState('')
  const [unlockError, setUnlockError] = useState('')

  // Reset confirmation modal
  const [isResetModalOpen, setIsResetModalOpen] = useState(false)

  // MQTT state
  const [mqttStatus, setMqttStatus] = useState('Menghubungkan...')
  const [activeBroker, setActiveBroker] = useState('')
  const [lastUpdate, setLastUpdate] = useState('--:--:--')
  const clientRef = useRef<MqttClient | null>(null)
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [telemetry, setTelemetry] = useState<CalibrationTelemetry>({
    adc: null,
    voltage: null,
    rs: null,
    ro: null,
    ratio: null,
    ppm: null,
    calStatus: 'MENUNGGU',
    calProgress: 0,
    vcc: null,
    rload: null,
    divider: null,
    cleanAirFactor: null,
    adcVref: null,
    curveA: null,
    curveB: null,
    refAvailable: false,
    hcho: null,
    tvoc: null,
    pm25: null,
    pm10: null,
    co: null,
    co2: null,
  })

  const [calInputs, setCalInputs] = useState({
    ro: '',
    vcc: '5.0',
    rload: '10.0',
    divider: '1.5',
    cleanAirFactor: '3.6',
    adcVref: '3.3',
    curveA: '116.6021',
    curveB: '-2.7690',
  })

  const [refInputs, setRefInputs] = useState({
    hcho: '',
    tvoc: '',
    pm25: '',
    pm10: '',
    co: '',
    co2: '',
    rawCsv: '',
  })

  const [logs, setLogs] = useState<MqttLogItem[]>([])
  const [toast, setToast] = useState<{ text: string; color: string } | null>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const primaryBroker = process.env.NEXT_PUBLIC_BROKER_URL || 'ws://192.168.0.101:9001'
  const fallbackBroker = process.env.NEXT_PUBLIC_BROKER2_URL || 'wss://ws-awg03.qbyte.web.id'
  const truePin = process.env.NEXT_PUBLIC_INFO_PIN || '123456'

  const showToast = useCallback((text: string, color = 'bg-blue-600') => {
    setToast({ text, color })
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(null), 3000)
  }, [])

  useEffect(() => {
    const hostname = window.location.hostname
    const isLocal =
      ['localhost', '127.0.0.1', '192.168.0.100'].includes(hostname) ||
      hostname.startsWith('192.168.') ||
      hostname.startsWith('10.') ||
      hostname.startsWith('172.') ||
      hostname.endsWith('.local')

    if (isLocal) {
      setIsRestricted(false)
      setIsControlsUnlocked(true)
    } else {
      setIsRestricted(true)
      setIsControlsUnlocked(false)
    }
  }, [])

  useEffect(() => {
    const savedTheme = localStorage.getItem('color-theme')
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches
    if (savedTheme === 'dark' || (!savedTheme && prefersDark)) {
      setDarkMode(true)
      document.documentElement.classList.add('dark')
    }
  }, [])

  const toggleTheme = () => {
    const next = !darkMode
    setDarkMode(next)
    if (next) {
      document.documentElement.classList.add('dark')
      localStorage.setItem('color-theme', 'dark')
    } else {
      document.documentElement.classList.remove('dark')
      localStorage.setItem('color-theme', 'light')
    }
  }

  useEffect(() => {
    let isUnmounted = false

    const connectToBroker = (brokerUrl: string, isFallback = false, forceSingle = false) => {
      if (isUnmounted) return
      setActiveBroker(brokerUrl)
      setMqttStatus('Menghubungkan...')

      const client = mqtt.connect(brokerUrl, {
        clientId: `Toyaku_Kalibrasi_${Math.random().toString(16).slice(2, 8)}`,
        connectTimeout: 5000,
        reconnectPeriod: 3000,
      })

      client.on('connect', () => {
        if (isUnmounted) return
        if (forceSingle) {
          setMqttStatus('Terhubung ke Server Cloud')
        } else {
          setMqttStatus(`Terhubung ke ${isFallback ? 'broker cadangan' : 'broker utama'}`)
        }

        client.subscribe([
          'awg/sensor/mq135/#',
          'awg/status/mq135/#',
          'awg/cmd/mq135/#',
        ])
      })

      client.on('error', () => {
        if (isUnmounted) return
        if (!forceSingle && !isFallback) {
          setMqttStatus('Mencoba broker cadangan...')
          retryTimerRef.current = setTimeout(() => {
            client.end(true)
            connectToBroker(fallbackBroker, true)
          }, 2000)
        } else {
          setMqttStatus('Gagal terhubung ke broker')
        }
      })

      client.on('message', (topic, message) => {
        if (isUnmounted) return
        const payload = message.toString()
        const timeStr = new Date().toLocaleTimeString('id-ID')
        setLastUpdate(timeStr)

        setLogs((prev) => [
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            topic,
            payload,
            timestamp: timeStr,
          },
          ...prev.slice(0, 49),
        ])

        if (topic === 'awg/sensor/mq135/json') {
          try {
            const parsed = JSON.parse(payload) as Record<string, unknown>
            const toNum = (k: string): number | null => {
              const v = parsed[k]
              return typeof v === 'number' && Number.isFinite(v) ? v : null
            }

            setTelemetry((prev) => ({
              ...prev,
              adc: toNum('adc') ?? prev.adc,
              voltage: toNum('voltage') ?? prev.voltage,
              rs: toNum('rs'),
              ro: toNum('ro') ?? prev.ro,
              ratio: toNum('ratio'),
              ppm: toNum('ppm'),
              vcc: toNum('vcc') ?? prev.vcc,
              rload: toNum('rload') ?? prev.rload,
              divider: toNum('divider') ?? prev.divider,
              cleanAirFactor: toNum('clean_air_factor') ?? prev.cleanAirFactor,
              adcVref: toNum('adc_vref') ?? prev.adcVref,
              curveA: toNum('curve_a') ?? prev.curveA,
              curveB: toNum('curve_b') ?? prev.curveB,
              refAvailable: Boolean(parsed.ref_available),
              hcho: toNum('hcho'),
              tvoc: toNum('tvoc'),
              pm25: toNum('pm25'),
              pm10: toNum('pm10'),
              co: toNum('co'),
              co2: toNum('co2'),
            }))
          } catch {
            // Abaikan JSON tidak valid
          }
          return
        }

        const num = parseNumericPayload(payload)

        switch (topic) {
          case 'awg/sensor/mq135/adc':
            setTelemetry((prev) => ({ ...prev, adc: num }))
            break
          case 'awg/sensor/mq135/voltage':
            setTelemetry((prev) => ({ ...prev, voltage: num }))
            break
          case 'awg/sensor/mq135/rs':
            setTelemetry((prev) => ({ ...prev, rs: num }))
            break
          case 'awg/sensor/mq135/ro':
          case 'awg/status/mq135/ro':
            setTelemetry((prev) => ({ ...prev, ro: num }))
            if (num !== null) {
              setCalInputs((prev) => (prev.ro === '' ? { ...prev, ro: num.toFixed(3) } : prev))
            }
            break
          case 'awg/sensor/mq135/ratio':
            setTelemetry((prev) => ({ ...prev, ratio: num }))
            break
          case 'awg/sensor/mq135/ppm':
            setTelemetry((prev) => ({ ...prev, ppm: num }))
            break
          case 'awg/status/mq135/calibration':
            setTelemetry((prev) => ({ ...prev, calStatus: payload.trim() || 'IDLE' }))
            break
          case 'awg/status/mq135/cal_progress':
            setTelemetry((prev) => ({ ...prev, calProgress: num ?? 0 }))
            break
          case 'awg/status/mq135/vcc':
            setTelemetry((prev) => ({ ...prev, vcc: num }))
            if (num !== null) setCalInputs((prev) => ({ ...prev, vcc: num.toFixed(2) }))
            break
          case 'awg/status/mq135/rload':
            setTelemetry((prev) => ({ ...prev, rload: num }))
            if (num !== null) setCalInputs((prev) => ({ ...prev, rload: num.toFixed(2) }))
            break
          case 'awg/status/mq135/divider':
            setTelemetry((prev) => ({ ...prev, divider: num }))
            if (num !== null) setCalInputs((prev) => ({ ...prev, divider: num.toFixed(3) }))
            break
          case 'awg/status/mq135/clean_air_factor':
            setTelemetry((prev) => ({ ...prev, cleanAirFactor: num }))
            if (num !== null) setCalInputs((prev) => ({ ...prev, cleanAirFactor: num.toFixed(3) }))
            break
          case 'awg/status/mq135/adc_vref':
            setTelemetry((prev) => ({ ...prev, adcVref: num }))
            if (num !== null) setCalInputs((prev) => ({ ...prev, adcVref: num.toFixed(3) }))
            break
          case 'awg/status/mq135/curve_a':
            setTelemetry((prev) => ({ ...prev, curveA: num }))
            if (num !== null) setCalInputs((prev) => ({ ...prev, curveA: num.toFixed(4) }))
            break
          case 'awg/status/mq135/curve_b':
            setTelemetry((prev) => ({ ...prev, curveB: num }))
            if (num !== null) setCalInputs((prev) => ({ ...prev, curveB: num.toFixed(4) }))
            break
          case 'awg/sensor/mq135/ref/available':
            setTelemetry((prev) => ({ ...prev, refAvailable: payload.trim() === 'true' }))
            break
          case 'awg/sensor/mq135/ref/hcho':
            setTelemetry((prev) => ({ ...prev, hcho: num }))
            break
          case 'awg/sensor/mq135/ref/tvoc':
            setTelemetry((prev) => ({ ...prev, tvoc: num }))
            break
          case 'awg/sensor/mq135/ref/pm25':
            setTelemetry((prev) => ({ ...prev, pm25: num }))
            break
          case 'awg/sensor/mq135/ref/pm10':
            setTelemetry((prev) => ({ ...prev, pm10: num }))
            break
          case 'awg/sensor/mq135/ref/co':
            setTelemetry((prev) => ({ ...prev, co: num }))
            break
          case 'awg/sensor/mq135/ref/co2':
            setTelemetry((prev) => ({ ...prev, co2: num }))
            break
        }
      })

      clientRef.current = client
    }

    const hostname = window.location.hostname
    const isLocal =
      ['localhost', '127.0.0.1', '192.168.0.100'].includes(hostname) ||
      hostname.startsWith('192.168.') ||
      hostname.startsWith('10.') ||
      hostname.startsWith('172.') ||
      hostname.endsWith('.local')

    if (isLocal) {
      connectToBroker(primaryBroker, false)
    } else {
      connectToBroker(fallbackBroker, true, true)
    }

    return () => {
      isUnmounted = true
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current)
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
      clientRef.current?.end(true)
    }
  }, [primaryBroker, fallbackBroker])

  const publishCommand = (topic: string, payload: string, label: string) => {
    if (isRestricted && !isControlsUnlocked) {
      setIsUnlockModalOpen(true)
      return
    }
    if (!clientRef.current?.connected) {
      showToast('Koneksi MQTT terputus. Gagal mengirim perintah.', 'bg-red-600')
      return
    }
    clientRef.current.publish(topic, payload, { retain: false })
    showToast(`Terkirim (${label}): ${payload}`, 'bg-emerald-600')
  }

  const handleSendCalParam = (topic: string, rawVal: string, label: string, allowZero = false) => {
    const parsed = parseFloat(rawVal)
    if (!Number.isFinite(parsed) || (allowZero ? parsed < 0 : parsed <= 0)) {
      showToast(`Nilai ${label} tidak valid.`, 'bg-red-600')
      return
    }
    publishCommand(topic, parsed.toString(), label)
  }

  const handleSendAllRef = (e: React.FormEvent) => {
    e.preventDefault()
    const fields = [refInputs.hcho, refInputs.tvoc, refInputs.pm25, refInputs.pm10, refInputs.co, refInputs.co2]
    const parsed = fields.map((v) => (v.trim() === '' ? -1 : parseFloat(v)))
    if (parsed.some((n) => !Number.isFinite(n))) {
      showToast('Pastikan seluruh nilai referensi berupa angka.', 'bg-red-600')
      return
    }
    publishCommand('awg/cmd/mq135/ref', parsed.join(','), 'Data Pembanding')
  }

  const handleSendRawRefCsv = () => {
    const raw = refInputs.rawCsv.trim()
    if (!raw) {
      showToast('Masukkan string REF terlebih dahulu.', 'bg-red-600')
      return
    }
    const cleaned = raw.toUpperCase().startsWith('REF,') ? raw.slice(4) : raw
    const parts = cleaned.split(',').map((s) => s.trim())
    if (parts.length !== 6 || parts.some((p) => p === '' || !Number.isFinite(parseFloat(p)))) {
      showToast('Format harus 6 angka: REF,HCHO,TVOC,PM25,PM10,CO,CO2', 'bg-red-600')
      return
    }
    setRefInputs((prev) => ({
      ...prev,
      hcho: parts[0],
      tvoc: parts[1],
      pm25: parts[2],
      pm10: parts[3],
      co: parts[4],
      co2: parts[5],
    }))
    publishCommand('awg/cmd/mq135/ref', parts.join(','), 'REF CSV')
  }

  const handleUnlockSubmit = () => {
    if (unlockPinInput === truePin) {
      setIsControlsUnlocked(true)
      setIsUnlockModalOpen(false)
      setUnlockPinInput('')
      setUnlockError('')
      showToast('Akses kalibrasi dibuka!', 'bg-emerald-600')
    } else {
      setUnlockError('PIN Salah!')
      setUnlockPinInput('')
    }
  }

  const isCalibrating = telemetry.calStatus === 'CALIBRATING'
  const controlsLocked = isRestricted && !isControlsUnlocked

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-gray-100 pb-12">
      {toast && (
        <div className={`fixed top-4 right-4 z-50 flex items-center shadow-lg rounded-lg px-4 py-2.5 text-white text-xs font-medium ${toast.color}`}>
          {toast.text}
        </div>
      )}

      {/* Header */}
      <header className="bg-white dark:bg-gray-800 shadow-sm border-b border-gray-200 dark:border-gray-700 sticky top-0 z-40">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 py-2.5 flex justify-between items-center gap-2">
          <div className="flex items-center space-x-3">
            <button
              onClick={() => router.push('/')}
              className="p-2 rounded-full hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
              title="Kembali ke Dashboard Utama"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 text-gray-600 dark:text-gray-300" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
              </svg>
            </button>
            <div>
              <div className="flex items-center space-x-2">
                <h1 className="text-base sm:text-xl font-bold text-gray-900 dark:text-white">
                  Kalibrasi Sensor MQ-135
                </h1>
                <span className="hidden sm:inline-block px-2 py-0.5 rounded text-[11px] font-semibold bg-indigo-100 text-indigo-800 dark:bg-indigo-900/50 dark:text-indigo-300">
                  Admin / URL Langsung
                </span>
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Konfigurasi EEPROM, Kalibrasi Udara Bersih (Ro) & Data Pembanding via MQTT
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-2 sm:space-x-3">
            <span
              className={`px-2.5 py-1 rounded-full text-xs font-medium flex items-center ${
                mqttStatus.includes('Terhubung')
                  ? 'bg-green-100 text-green-800 dark:bg-green-900/50 dark:text-green-300'
                  : mqttStatus.includes('Mencoba')
                    ? 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/50 dark:text-yellow-300'
                    : 'bg-red-100 text-red-800 dark:bg-red-900/50 dark:text-red-300'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full mr-1.5 ${
                  mqttStatus.includes('Terhubung') ? 'bg-green-500 animate-pulse' : 'bg-red-500'
                }`}
              />
              {mqttStatus}
            </span>
            <span className="text-xs text-gray-500 dark:text-gray-400 font-mono hidden md:inline">
              {lastUpdate}
            </span>
            <button
              onClick={toggleTheme}
              className="p-2 rounded-full hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300"
              title="Ganti Tema"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d={
                    darkMode
                      ? 'M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z'
                      : 'M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z'
                  }
                />
              </svg>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-3 sm:px-6 py-5 space-y-6">
        {/* Live Reading Strip for Calibration Feedback */}
        <section className="bg-white dark:bg-gray-800 rounded-2xl p-4 border border-gray-200 dark:border-gray-700">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-gray-700 dark:text-gray-300">
                Pembacaan Live MQ-135
              </span>
              <span className="px-2 py-0.5 rounded text-[11px] font-mono font-semibold bg-teal-100 text-teal-800 dark:bg-teal-900/50 dark:text-teal-300">
                Status: {telemetry.calStatus}
                {isCalibrating ? ` (${telemetry.calProgress}%)` : ''}
              </span>
            </div>
            <button
              onClick={() => router.push('/air-quality')}
              className="text-xs font-medium text-teal-600 dark:text-teal-400 hover:underline"
            >
              Lihat Halaman Air Quality →
            </button>
          </div>

          {isCalibrating && (
            <div className="mb-4">
              <div className="flex justify-between text-xs text-gray-600 dark:text-gray-300 mb-1">
                <span>Mengambil 100 sampel udara bersih di Wemos D1 Mini...</span>
                <span className="font-mono font-bold">{telemetry.calProgress}%</span>
              </div>
              <div className="h-2.5 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
                <div
                  className="h-full bg-teal-500 transition-all duration-300"
                  style={{ width: `${Math.min(100, Math.max(0, telemetry.calProgress))}%` }}
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-900/50 border border-gray-100 dark:border-gray-700">
              <div className="text-[11px] text-gray-500 dark:text-gray-400">Raw ADC</div>
              <div className="text-xl font-bold font-mono">{telemetry.adc ?? '--'}</div>
            </div>
            <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-900/50 border border-gray-100 dark:border-gray-700">
              <div className="text-[11px] text-gray-500 dark:text-gray-400">Tegangan (V)</div>
              <div className="text-xl font-bold font-mono text-blue-600 dark:text-blue-400">
                {telemetry.voltage !== null ? `${telemetry.voltage.toFixed(3)}V` : '--'}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-900/50 border border-gray-100 dark:border-gray-700">
              <div className="text-[11px] text-gray-500 dark:text-gray-400">Rs (kΩ)</div>
              <div className="text-xl font-bold font-mono text-indigo-600 dark:text-indigo-400">
                {formatVal(telemetry.rs, 3)}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-900/50 border border-gray-100 dark:border-gray-700">
              <div className="text-[11px] text-gray-500 dark:text-gray-400">Ro (kΩ)</div>
              <div className="text-xl font-bold font-mono text-emerald-600 dark:text-emerald-400">
                {formatVal(telemetry.ro, 3)}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-900/50 border border-gray-100 dark:border-gray-700">
              <div className="text-[11px] text-gray-500 dark:text-gray-400">Rasio Rs/Ro</div>
              <div className="text-xl font-bold font-mono text-teal-600 dark:text-teal-400">
                {formatVal(telemetry.ratio, 3)}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-900/50 border border-gray-100 dark:border-gray-700">
              <div className="text-[11px] text-gray-500 dark:text-gray-400">Estimasi CO₂</div>
              <div className="text-xl font-bold font-mono text-amber-600 dark:text-amber-400">
                {telemetry.ppm !== null ? `${Math.round(telemetry.ppm)} ppm` : 'NA'}
              </div>
            </div>
          </div>
        </section>

        {/* Calibration Controls & Reference Inputs */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Calibration Panel */}
          <div className="bg-white dark:bg-gray-800 rounded-2xl p-5 border border-gray-200 dark:border-gray-700 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold uppercase tracking-wider text-gray-800 dark:text-gray-200">
                  Parameter Kalibrasi MQ-135
                </h2>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  Semua perubahan disimpan permanen ke EEPROM Wemos D1 Mini
                </p>
              </div>
              {controlsLocked && (
                <button
                  onClick={() => setIsUnlockModalOpen(true)}
                  className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold"
                >
                  Buka Kunci PIN
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <button
                onClick={() => publishCommand('awg/cmd/mq135/cal', 'CAL', 'Kalibrasi Ro')}
                disabled={isCalibrating}
                className="py-2.5 px-3 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-xs font-semibold transition"
              >
                {isCalibrating ? `Kalibrasi (${telemetry.calProgress}%)` : 'Kalibrasi Ro (Udara Bersih)'}
              </button>
              <button
                onClick={() => publishCommand('awg/cmd/mq135/cal', 'CAL_CO2', 'Kalibrasi ke CO2 Ref')}
                disabled={isCalibrating || telemetry.co2 === null || telemetry.co2 <= 0}
                title="Sesuaikan Ro agar pembacaan MQ-135 sama dengan nilai CO2 alat pembanding saat ini"
                className="py-2.5 px-3 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-semibold transition"
              >
                Sesuaikan Ro ke CO₂ Ref
              </button>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => publishCommand('awg/cmd/mq135/measure', '1', 'Ukur Langsung')}
                  className="py-2.5 px-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition"
                >
                  Ukur
                </button>
                <button
                  onClick={() => publishCommand('awg/cmd/mq135/show', 'SHOW', 'Sync Parameter')}
                  className="py-2.5 px-2 rounded-lg bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-800 dark:text-white text-xs font-semibold transition"
                >
                  Sync
                </button>
              </div>
            </div>

            <div className="space-y-2.5 pt-2 border-t border-gray-100 dark:border-gray-700">
              {[
                {
                  key: 'ro' as const,
                  label: 'Nilai Ro Manual (kOhm)',
                  topic: 'awg/cmd/mq135/ro',
                  live: telemetry.ro !== null ? telemetry.ro.toFixed(3) : '0.000',
                  allowZero: true,
                },
                {
                  key: 'vcc' as const,
                  label: 'VCC Sensor (V)',
                  topic: 'awg/cmd/mq135/vcc',
                  live: telemetry.vcc !== null ? telemetry.vcc.toFixed(2) : '5.00',
                  allowZero: false,
                },
                {
                  key: 'rload' as const,
                  label: 'R Load (kOhm)',
                  topic: 'awg/cmd/mq135/rload',
                  live: telemetry.rload !== null ? telemetry.rload.toFixed(2) : '10.00',
                  allowZero: false,
                },
                {
                  key: 'divider' as const,
                  label: 'Voltage Divider',
                  topic: 'awg/cmd/mq135/divider',
                  live: telemetry.divider !== null ? telemetry.divider.toFixed(3) : '1.500',
                  allowZero: false,
                },
                {
                  key: 'cleanAirFactor' as const,
                  label: 'Clean Air Factor (Rs/Ro)',
                  topic: 'awg/cmd/mq135/clean_air_factor',
                  live: telemetry.cleanAirFactor !== null ? telemetry.cleanAirFactor.toFixed(3) : '3.600',
                  allowZero: false,
                },
                {
                  key: 'adcVref' as const,
                  label: 'ADC Vref A0 Wemos (V)',
                  topic: 'awg/cmd/mq135/adc_vref',
                  live: telemetry.adcVref !== null ? telemetry.adcVref.toFixed(3) : '3.300',
                  allowZero: false,
                  allowNegative: false,
                },
                {
                  key: 'curveA' as const,
                  label: 'Kurva CO₂ Koefisien A (a * ratio^b)',
                  topic: 'awg/cmd/mq135/curve_a',
                  live: telemetry.curveA !== null ? telemetry.curveA.toFixed(4) : '116.6021',
                  allowZero: false,
                  allowNegative: false,
                },
                {
                  key: 'curveB' as const,
                  label: 'Kurva CO₂ Eksponen B (negatif)',
                  topic: 'awg/cmd/mq135/curve_b',
                  live: telemetry.curveB !== null ? telemetry.curveB.toFixed(4) : '-2.7690',
                  allowZero: false,
                  allowNegative: true,
                },
              ].map((param) => (
                <div
                  key={param.key}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-lg bg-gray-50 dark:bg-gray-900/50 border border-gray-100 dark:border-gray-700/70"
                >
                  <div>
                    <div className="text-xs font-semibold text-gray-800 dark:text-gray-200">{param.label}</div>
                    <div className="text-[11px] text-gray-500 dark:text-gray-400 font-mono">
                      Aktif: <span className="text-teal-600 dark:text-teal-400 font-semibold">{param.live}</span> • {param.topic}
                    </div>
                  </div>
                  <div className="flex items-center space-x-2">
                    <input
                      type="number"
                      step="any"
                      value={calInputs[param.key]}
                      onChange={(e) => setCalInputs((prev) => ({ ...prev, [param.key]: e.target.value }))}
                      placeholder={param.live}
                      className="w-28 px-2.5 py-1.5 text-xs font-mono rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-teal-500"
                    />
                    <button
                      onClick={() => {
                        const rawVal = calInputs[param.key]
                        const parsed = parseFloat(rawVal)
                        const valid =
                          Number.isFinite(parsed) &&
                          (param.allowNegative ? parsed !== 0 : param.allowZero ? parsed >= 0 : parsed > 0)
                        if (!valid) {
                          showToast(`Nilai ${param.label} tidak valid.`, 'bg-red-600')
                          return
                        }
                        publishCommand(param.topic, parsed.toString(), param.label)
                      }}
                      className="px-3 py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium transition"
                    >
                      Kirim
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex justify-end pt-1">
              <button
                onClick={() => (controlsLocked ? setIsUnlockModalOpen(true) : setIsResetModalOpen(true))}
                className="text-xs font-medium text-red-600 dark:text-red-400 hover:underline"
              >
                Reset Parameter Kalibrasi ke Default
              </button>
            </div>
          </div>

          {/* Reference Comparison Panel */}
          <div className="bg-white dark:bg-gray-800 rounded-2xl p-5 border border-gray-200 dark:border-gray-700 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold uppercase tracking-wider text-gray-800 dark:text-gray-200">
                  Input Alat Pembanding (Referensi)
                </h2>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  Kirim nilai referensi ke Wemos untuk sinkronisasi MQTT & log CSV
                </p>
              </div>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                  telemetry.refAvailable
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-300'
                    : 'bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-300'
                }`}
              >
                {telemetry.refAvailable ? 'Referensi Aktif' : 'Belum Ada Referensi'}
              </span>
            </div>

            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
              {[
                { label: 'HCHO', unit: 'mg/m³', val: telemetry.hcho, dec: 3 },
                { label: 'TVOC', unit: 'mg/m³', val: telemetry.tvoc, dec: 3 },
                { label: 'PM2.5', unit: 'ug/m³', val: telemetry.pm25, dec: 2 },
                { label: 'PM10', unit: 'ug/m³', val: telemetry.pm10, dec: 2 },
                { label: 'CO', unit: 'ppm', val: telemetry.co, dec: 2 },
                { label: 'CO2', unit: 'ppm', val: telemetry.co2, dec: 2 },
              ].map((item) => (
                <div
                  key={item.label}
                  className="p-2.5 rounded-lg bg-gray-50 dark:bg-gray-900/60 border border-gray-100 dark:border-gray-700 text-center"
                >
                  <div className="text-[10px] font-bold text-gray-500 dark:text-gray-400">{item.label}</div>
                  <div className="text-sm font-bold font-mono mt-0.5 text-gray-900 dark:text-white">
                    {formatVal(item.val, item.dec)}
                  </div>
                  <div className="text-[10px] text-gray-400">{item.unit}</div>
                </div>
              ))}
            </div>

            <div className="p-3 rounded-lg bg-gray-50 dark:bg-gray-900/50 border border-gray-200 dark:border-gray-700 space-y-2">
              <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">
                Input Cepat Format Serial (<code className="font-mono">REF,HCHO,TVOC,PM25,PM10,CO,CO2</code>)
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={refInputs.rawCsv}
                  onChange={(e) => setRefInputs((prev) => ({ ...prev, rawCsv: e.target.value }))}
                  placeholder="REF,156,0,20,28,0,0"
                  className="flex-1 px-3 py-1.5 text-xs font-mono rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <button
                  type="button"
                  onClick={handleSendRawRefCsv}
                  className="px-3.5 py-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
                >
                  Kirim REF
                </button>
              </div>
            </div>

            <form onSubmit={handleSendAllRef} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {[
                  { key: 'hcho' as const, label: 'HCHO (mg/m³)', topic: 'awg/cmd/mq135/ref/hcho' },
                  { key: 'tvoc' as const, label: 'TVOC (mg/m³)', topic: 'awg/cmd/mq135/ref/tvoc' },
                  { key: 'pm25' as const, label: 'PM2.5 (ug/m³)', topic: 'awg/cmd/mq135/ref/pm25' },
                  { key: 'pm10' as const, label: 'PM10 (ug/m³)', topic: 'awg/cmd/mq135/ref/pm10' },
                  { key: 'co' as const, label: 'CO (ppm)', topic: 'awg/cmd/mq135/ref/co' },
                  { key: 'co2' as const, label: 'CO2 (ppm)', topic: 'awg/cmd/mq135/ref/co2' },
                ].map((item) => (
                  <div key={item.key} className="flex items-center justify-between gap-2 p-2 rounded-lg border border-gray-200 dark:border-gray-700">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-gray-800 dark:text-gray-200">{item.label}</div>
                      <div className="text-[10px] font-mono text-gray-400 truncate">{item.topic}</div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <input
                        type="number"
                        step="any"
                        value={refInputs[item.key]}
                        onChange={(e) => setRefInputs((prev) => ({ ...prev, [item.key]: e.target.value }))}
                        placeholder="0"
                        className="w-20 px-2 py-1 text-xs font-mono rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const num = parseFloat(refInputs[item.key])
                          if (!Number.isFinite(num)) {
                            showToast(`Nilai ${item.label} tidak valid.`, 'bg-red-600')
                            return
                          }
                          publishCommand(item.topic, num.toString(), item.label)
                        }}
                        className="px-2 py-1 rounded bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-xs font-medium"
                      >
                        Set
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="submit"
                  className="flex-1 py-2 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition"
                >
                  Kirim Semua Pembanding (awg/cmd/mq135/ref)
                </button>
                <button
                  type="button"
                  onClick={() => publishCommand('awg/cmd/mq135/clear_ref', 'CLEAR', 'Hapus Referensi')}
                  className="py-2 px-4 rounded-lg bg-red-500 hover:bg-red-600 text-white text-xs font-semibold transition"
                >
                  CLEAR
                </button>
              </div>
            </form>
          </div>
        </section>

        {/* Topics Reference & Live MQTT Log */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white dark:bg-gray-800 rounded-2xl p-5 border border-gray-200 dark:border-gray-700">
            <h2 className="text-sm font-bold uppercase tracking-wider text-gray-800 dark:text-gray-200 mb-3">
              Daftar Topik Kalibrasi MQTT
            </h2>
            <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
              {CALIBRATION_TOPICS.map((item) => (
                <div
                  key={item.topic}
                  className="flex items-start justify-between gap-2 text-xs py-1.5 border-b border-gray-100 dark:border-gray-700/50"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                        item.dir === 'CMD'
                          ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/50 dark:text-indigo-300'
                          : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-300'
                      }`}
                    >
                      {item.dir}
                    </span>
                    <code className="font-mono text-gray-800 dark:text-gray-200 truncate">{item.topic}</code>
                  </div>
                  <span className="text-[11px] text-gray-500 dark:text-gray-400 text-right">{item.desc}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white dark:bg-gray-800 rounded-2xl p-5 border border-gray-200 dark:border-gray-700 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-bold uppercase tracking-wider text-gray-800 dark:text-gray-200">
                  Live Log MQTT Kalibrasi
                </h2>
                <button
                  onClick={() => setLogs([])}
                  className="text-xs text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
                >
                  Bersihkan Log
                </button>
              </div>
              <div className="bg-gray-900 text-green-400 font-mono text-xs rounded-lg p-3 h-64 overflow-y-auto space-y-1">
                {logs.length === 0 ? (
                  <div className="text-gray-500 italic py-4 text-center">
                    Menunggu pesan MQTT awg/*/mq135/*...
                  </div>
                ) : (
                  logs.map((item) => (
                    <div key={item.id} className="flex items-start gap-2 border-b border-gray-800/80 pb-1">
                      <span className="text-gray-500 text-[10px] shrink-0">[{item.timestamp}]</span>
                      <span className="text-cyan-400 shrink-0">{item.topic}:</span>
                      <span className="text-white break-all">{item.payload}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
            <div className="mt-2 flex justify-between text-[11px] text-gray-500 dark:text-gray-400">
              <span>Broker: {activeBroker || primaryBroker}</span>
              <span>Log aktif: {logs.length}</span>
            </div>
          </div>
        </section>
      </main>

      {/* Modal Konfirmasi Reset */}
      {isResetModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-xl max-w-sm w-full p-6">
            <h3 className="text-base font-bold text-gray-900 dark:text-white mb-2">
              Reset Parameter Kalibrasi?
            </h3>
            <p className="text-xs text-gray-600 dark:text-gray-300 mb-5">
              Seluruh parameter (VCC, RLoad, Divider, Clean Air Factor, Vref) akan dikembalikan ke bawaan dan nilai Ro akan direset ke 0 (belum dikalibrasi).
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => setIsResetModalOpen(false)}
                className="flex-1 py-2 rounded-lg bg-gray-200 dark:bg-gray-700 text-xs font-semibold"
              >
                Batal
              </button>
              <button
                onClick={() => {
                  publishCommand('awg/cmd/mq135/cal', 'RESET', 'Reset Default')
                  setIsResetModalOpen(false)
                }}
                className="flex-1 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
              >
                Ya, Reset
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Unlock PIN */}
      {isUnlockModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl max-w-xs w-full overflow-hidden">
            <div className="bg-gray-50 dark:bg-gray-700/50 p-4 border-b border-gray-100 dark:border-gray-700 flex justify-between items-center">
              <h3 className="font-bold text-sm text-gray-900 dark:text-white">Masukkan PIN Kalibrasi</h3>
              <button
                onClick={() => setIsUnlockModalOpen(false)}
                className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
              >
                ✕
              </button>
            </div>

            <div className="p-6">
              <div className="mb-4">
                <div
                  className={`h-11 bg-gray-100 dark:bg-gray-900 rounded-lg flex items-center justify-center text-xl tracking-widest font-mono border-2 ${
                    unlockError ? 'border-red-500 text-red-500' : 'border-transparent text-gray-900 dark:text-white'
                  }`}
                >
                  {unlockPinInput.split('').map(() => '•').join('') || (
                    <span className="text-gray-400 text-xs font-sans tracking-normal opacity-50">Masukkan PIN</span>
                  )}
                </div>
                {unlockError && <p className="text-red-500 text-xs text-center mt-1.5 font-medium">{unlockError}</p>}
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((num) => (
                  <button
                    key={num}
                    onClick={() => {
                      if (unlockPinInput.length < 6) {
                        setUnlockPinInput((prev) => prev + num.toString())
                        setUnlockError('')
                      }
                    }}
                    className="h-11 rounded-lg bg-gray-100 dark:bg-gray-700 text-gray-800 dark:text-white font-semibold text-base hover:bg-gray-200 dark:hover:bg-gray-600 transition"
                  >
                    {num}
                  </button>
                ))}
                <button
                  onClick={() => {
                    setUnlockPinInput('')
                    setUnlockError('')
                  }}
                  className="h-11 rounded-lg bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 font-medium text-xs uppercase hover:bg-red-100 dark:hover:bg-red-900/40 transition"
                >
                  Clear
                </button>
                <button
                  onClick={() => {
                    if (unlockPinInput.length < 6) {
                      setUnlockPinInput((prev) => prev + '0')
                      setUnlockError('')
                    }
                  }}
                  className="h-11 rounded-lg bg-gray-100 dark:bg-gray-700 text-gray-800 dark:text-white font-semibold text-base hover:bg-gray-200 dark:hover:bg-gray-600 transition"
                >
                  0
                </button>
                <button
                  onClick={() => {
                    setUnlockPinInput((prev) => prev.slice(0, -1))
                    setUnlockError('')
                  }}
                  className="h-11 rounded-lg bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600 transition"
                >
                  ⌫
                </button>
              </div>

              <button
                onClick={handleUnlockSubmit}
                className="w-full mt-4 py-2.5 bg-teal-600 hover:bg-teal-700 text-white rounded-lg font-medium text-xs shadow-md transition"
              >
                Buka Akses Kalibrasi
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
