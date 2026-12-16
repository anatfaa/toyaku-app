'use client'

import React, { useState, useEffect, useRef, useCallback } from 'react'
import mqtt, { MqttClient } from 'mqtt'
import { useRouter } from 'next/navigation'

interface Mq135Telemetry {
  adc: number | null
  voltage: number | null
  rs: number | null
  ro: number | null
  ratio: number | null
  ppm: number | null
  temp: number | null
  humidity: number | null
  calStatus: string
  calProgress: number
  refAvailable: boolean
  hcho: number | null
  tvoc: number | null
  pm25: number | null
  pm10: number | null
  co: number | null
  co2: number | null
}

interface HistoryRow {
  id: string
  time: string
  adc: number | null
  voltage: number | null
  rs: number | null
  ro: number | null
  ratio: number | null
  ppm: number | null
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

export default function AirQualityPage() {
  const router = useRouter()

  const [darkMode, setDarkMode] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)

  const [mqttStatus, setMqttStatus] = useState('Menghubungkan...')
  const [activeBroker, setActiveBroker] = useState('')
  const [lastUpdate, setLastUpdate] = useState('--:--:--')
  const clientRef = useRef<MqttClient | null>(null)
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [telemetry, setTelemetry] = useState<Mq135Telemetry>({
    adc: null,
    voltage: null,
    rs: null,
    ro: null,
    ratio: null,
    ppm: null,
    temp: null,
    humidity: null,
    calStatus: 'MENUNGGU',
    calProgress: 0,
    refAvailable: false,
    hcho: null,
    tvoc: null,
    pm25: null,
    pm10: null,
    co: null,
    co2: null,
  })

  const [history, setHistory] = useState<HistoryRow[]>([])
  const [logs, setLogs] = useState<MqttLogItem[]>([])
  const [toast, setToast] = useState<{ text: string; color: string } | null>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const primaryBroker = process.env.NEXT_PUBLIC_BROKER_URL || 'ws://192.168.0.101:9001'
  const fallbackBroker = process.env.NEXT_PUBLIC_BROKER2_URL || 'wss://ws-awg03.qbyte.web.id'

  const showToast = useCallback((text: string, color = 'bg-blue-600') => {
    setToast({ text, color })
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(null), 3000)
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

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen()
      setIsFullscreen(true)
    } else {
      document.exitFullscreen()
      setIsFullscreen(false)
    }
  }

  useEffect(() => {
    let isUnmounted = false

    const connectToBroker = (brokerUrl: string, isFallback = false, forceSingle = false) => {
      if (isUnmounted) return
      setActiveBroker(brokerUrl)
      setMqttStatus('Menghubungkan...')

      const client = mqtt.connect(brokerUrl, {
        clientId: `Toyaku_AirQuality_${Math.random().toString(16).slice(2, 8)}`,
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
          'awg/status/mq135/calibration',
          'awg/status/mq135/cal_progress',
          'awg/status/mq135/ro',
          'awg/sensor/temp',
          'awg/sensor/humidity',
          'awg/sensor/air',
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
          ...prev.slice(0, 39),
        ])

        if (topic === 'awg/sensor/mq135/json') {
          try {
            const parsed = JSON.parse(payload) as Record<string, unknown>
            const toNum = (k: string): number | null => {
              const v = parsed[k]
              return typeof v === 'number' && Number.isFinite(v) ? v : null
            }

            const row: HistoryRow = {
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              time: timeStr,
              adc: toNum('adc'),
              voltage: toNum('voltage'),
              rs: toNum('rs'),
              ro: toNum('ro'),
              ratio: toNum('ratio'),
              ppm: toNum('ppm'),
              hcho: toNum('hcho'),
              tvoc: toNum('tvoc'),
              pm25: toNum('pm25'),
              pm10: toNum('pm10'),
              co: toNum('co'),
              co2: toNum('co2'),
            }

            setHistory((prev) => [row, ...prev.slice(0, 99)])
            setTelemetry((prev) => ({
              ...prev,
              adc: row.adc ?? prev.adc,
              voltage: row.voltage ?? prev.voltage,
              rs: row.rs,
              ro: row.ro ?? prev.ro,
              ratio: row.ratio,
              ppm: row.ppm,
              refAvailable: Boolean(parsed.ref_available),
              hcho: row.hcho,
              tvoc: row.tvoc,
              pm25: row.pm25,
              pm10: row.pm10,
              co: row.co,
              co2: row.co2,
            }))
          } catch {
            // Abaikan JSON tidak valid
          }
          return
        }

        const num = parseNumericPayload(payload)

        switch (topic) {
          case 'awg/sensor/temp':
            setTelemetry((prev) => ({ ...prev, temp: num }))
            break
          case 'awg/sensor/humidity':
            setTelemetry((prev) => ({ ...prev, humidity: num }))
            break
          case 'awg/sensor/air':
            setTelemetry((prev) => (prev.adc === null ? { ...prev, adc: num } : prev))
            break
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

  const handleExportCsv = () => {
    if (history.length === 0) {
      showToast('Belum ada data sesi untuk diekspor.', 'bg-amber-600')
      return
    }
    const header = 'Waktu,ADC,Tegangan(V),Rs(kOhm),Ro(kOhm),Rs/Ro,PPM,HCHO(mg/m3),TVOC(mg/m3),PM2.5(ug/m3),PM10(ug/m3),CO(ppm),CO2(ppm)'
    const rows = history.map((r) =>
      [
        r.time,
        r.adc ?? 'NA',
        formatVal(r.voltage, 3),
        formatVal(r.rs, 3),
        formatVal(r.ro, 3),
        formatVal(r.ratio, 3),
        formatVal(r.ppm, 2),
        formatVal(r.hcho, 3),
        formatVal(r.tvoc, 3),
        formatVal(r.pm25, 2),
        formatVal(r.pm10, 2),
        formatVal(r.co, 2),
        formatVal(r.co2, 2),
      ].join(',')
    )
    const csvContent = [header, ...rows].join('\n')
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `mq135-air-quality-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  const getAirQualityAssessment = () => {
    if (telemetry.ro === null || telemetry.ro <= 0 || telemetry.ppm === null) {
      return {
        label: 'Belum Dikalibrasi',
        desc: 'Menunggu kalibrasi Ro agar estimasi CO₂ (ppm) dan rasio Rs/Ro dapat dihitung.',
        badgeClass: 'bg-slate-600 text-white',
        bannerClass: 'from-slate-800 via-slate-900 to-gray-900 border-slate-700',
      }
    }
    if (telemetry.ppm < 800) {
      return {
        label: 'Udara Bersih / Baik',
        desc: 'Kadar CO₂-eq rendah (< 800 ppm), kualitas udara di sekitar intake AWG baik.',
        badgeClass: 'bg-emerald-500 text-white',
        bannerClass: 'from-emerald-900 via-teal-900 to-slate-900 border-emerald-600/40',
      }
    }
    if (telemetry.ppm <= 1200) {
      return {
        label: 'Sedang',
        desc: 'Kadar CO₂-eq berada di kisaran normal-sedang (800–1200 ppm).',
        badgeClass: 'bg-amber-500 text-white',
        bannerClass: 'from-amber-900 via-orange-900 to-slate-900 border-amber-500/40',
      }
    }
    if (telemetry.ppm <= 2000) {
      return {
        label: 'Kurang Sehat',
        desc: 'Kadar CO₂-eq meningkat (1200–2000 ppm); pertimbangkan ventilasi ruangan.',
        badgeClass: 'bg-orange-600 text-white',
        bannerClass: 'from-orange-900 via-red-900 to-slate-900 border-orange-500/40',
      }
    }
    return {
      label: 'Tercemar / Buruk',
      desc: 'Kadar CO₂-eq tinggi (> 2000 ppm) terdeteksi di sekitar sensor.',
      badgeClass: 'bg-red-600 text-white',
      bannerClass: 'from-red-950 via-rose-900 to-slate-900 border-red-500/50',
    }
  }

  const assessment = getAirQualityAssessment()
  const isCalibrating = telemetry.calStatus === 'CALIBRATING'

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
                  Monitoring Kualitas Udara
                </h1>
                <span className="hidden sm:inline-block px-2 py-0.5 rounded text-[11px] font-semibold bg-teal-100 text-teal-800 dark:bg-teal-900/50 dark:text-teal-300">
                  Sensor MQ-135
                </span>
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Data Kualitas Udara Real-Time, Referensi Pembanding & Riwayat Sesi
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-2 sm:space-x-3">
            <div className="flex items-center space-x-2">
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
                <span className="hidden sm:inline">{mqttStatus}</span>
                <span className="sm:hidden">{mqttStatus.includes('Terhubung') ? 'MQTT OK' : 'Offline'}</span>
              </span>
              <span className="text-xs text-gray-500 dark:text-gray-400 font-mono hidden md:inline">
                {lastUpdate}
              </span>
            </div>

            <button
              onClick={() => router.push('/data-lainnya')}
              className="hidden md:inline-flex items-center px-2.5 py-1.5 rounded-lg bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-xs font-medium transition-colors"
            >
              Data Lainnya
            </button>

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

            <button
              onClick={toggleFullscreen}
              className="p-2 rounded-full hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300 hidden sm:block"
              title="Fullscreen"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                {isFullscreen ? (
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                ) : (
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4" />
                )}
              </svg>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-3 sm:px-6 py-5 space-y-6">
        {/* Hero Status Banner */}
        <section className={`bg-gradient-to-r ${assessment.bannerClass} text-white rounded-2xl p-5 shadow-md border`}>
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs uppercase tracking-wider text-gray-300 font-semibold">
                  Status Kualitas Udara MQ-135
                </span>
                <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${assessment.badgeClass}`}>
                  {assessment.label}
                </span>
                <span className="px-2 py-0.5 rounded text-[11px] font-mono bg-white/10 text-gray-200">
                  Sensor: {telemetry.calStatus}
                  {isCalibrating ? ` (${telemetry.calProgress}%)` : ''}
                </span>
              </div>
              <p className="text-xs sm:text-sm text-gray-200 max-w-2xl">{assessment.desc}</p>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-black/25 p-3 rounded-xl">
              <div>
                <div className="text-[11px] text-gray-300">Rasio Rs/Ro</div>
                <div className="text-lg font-bold font-mono">{formatVal(telemetry.ratio, 3)}</div>
              </div>
              <div>
                <div className="text-[11px] text-gray-300">Estimasi CO₂-eq</div>
                <div className="text-lg font-bold font-mono">
                  {telemetry.ppm !== null ? `${formatVal(telemetry.ppm, 1)} ppm` : 'NA'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-gray-300">Suhu (DHT11)</div>
                <div className="text-lg font-bold font-mono">
                  {telemetry.temp !== null ? `${telemetry.temp.toFixed(1)} °C` : '-- °C'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-gray-300">Kelembaban</div>
                <div className="text-lg font-bold font-mono">
                  {telemetry.humidity !== null ? `${telemetry.humidity.toFixed(1)} %` : '-- %'}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Section 1: Telemetry MQ-135 */}
        <section>
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-bold uppercase tracking-wider text-gray-700 dark:text-gray-300 flex items-center">
              <span className="w-2 h-4 bg-teal-500 rounded mr-2 inline-block" />
              Parameter Pembacaan MQ-135
            </h2>
            <span className="text-xs font-mono text-gray-500 dark:text-gray-400">awg/sensor/mq135/*</span>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="bg-white dark:bg-gray-800 rounded-xl p-4 border border-gray-200 dark:border-gray-700">
              <div className="text-[11px] font-semibold uppercase text-gray-500 dark:text-gray-400">Raw ADC</div>
              <div className="mt-1 text-2xl font-extrabold font-mono text-gray-900 dark:text-white">
                {telemetry.adc !== null ? telemetry.adc : '--'}
              </div>
              <div className="mt-1 text-[10px] text-gray-400 font-mono">0–1023 • /adc</div>
            </div>

            <div className="bg-white dark:bg-gray-800 rounded-xl p-4 border border-gray-200 dark:border-gray-700">
              <div className="text-[11px] font-semibold uppercase text-gray-500 dark:text-gray-400">Tegangan (V)</div>
              <div className="mt-1 text-2xl font-extrabold font-mono text-blue-600 dark:text-blue-400">
                {telemetry.voltage !== null ? `${telemetry.voltage.toFixed(3)}V` : '--'}
              </div>
              <div className="mt-1 text-[10px] text-gray-400 font-mono">Pra-divider • /voltage</div>
            </div>

            <div className="bg-white dark:bg-gray-800 rounded-xl p-4 border border-gray-200 dark:border-gray-700">
              <div className="text-[11px] font-semibold uppercase text-gray-500 dark:text-gray-400">Resistansi Rs</div>
              <div className="mt-1 text-2xl font-extrabold font-mono text-indigo-600 dark:text-indigo-400">
                {telemetry.rs !== null ? telemetry.rs.toFixed(3) : 'NA'}
              </div>
              <div className="mt-1 text-[10px] text-gray-400 font-mono">kOhm • /rs</div>
            </div>

            <div className="bg-white dark:bg-gray-800 rounded-xl p-4 border border-gray-200 dark:border-gray-700">
              <div className="text-[11px] font-semibold uppercase text-gray-500 dark:text-gray-400">Nilai Ro</div>
              <div className="mt-1 text-2xl font-extrabold font-mono text-emerald-600 dark:text-emerald-400">
                {telemetry.ro !== null ? telemetry.ro.toFixed(3) : '--'}
              </div>
              <div className="mt-1 text-[10px] text-gray-400 font-mono">kOhm • /ro</div>
            </div>

            <div className="bg-white dark:bg-gray-800 rounded-xl p-4 border border-gray-200 dark:border-gray-700">
              <div className="text-[11px] font-semibold uppercase text-gray-500 dark:text-gray-400">Rasio Rs/Ro</div>
              <div className="mt-1 text-2xl font-extrabold font-mono text-teal-600 dark:text-teal-400">
                {telemetry.ratio !== null ? telemetry.ratio.toFixed(3) : 'NA'}
              </div>
              <div className="mt-1 text-[10px] text-gray-400 font-mono">Faktor • /ratio</div>
            </div>

              <div className="bg-white dark:bg-gray-800 rounded-xl p-4 border border-gray-200 dark:border-gray-700">
              <div className="text-[11px] font-semibold uppercase text-gray-500 dark:text-gray-400">Estimasi CO₂</div>
              <div className="mt-1 text-2xl font-extrabold font-mono text-amber-600 dark:text-amber-400">
                {telemetry.ppm !== null ? Math.round(telemetry.ppm) : 'NA'}
              </div>
              <div className="mt-1 text-[10px] text-gray-400 font-mono">ppm CO₂-eq • /ppm</div>
            </div>
          </div>
        </section>

        {/* Section 2: Reference Comparison Display */}
        <section className="bg-white dark:bg-gray-800 rounded-2xl p-5 border border-gray-200 dark:border-gray-700">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h2 className="text-sm font-bold uppercase tracking-wider text-gray-800 dark:text-gray-200">
                Data Alat Pembanding (Referensi)
              </h2>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Nilai pembanding terkini dari topik <code className="font-mono">awg/sensor/mq135/ref/*</code>
              </p>
            </div>
            <span
              className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                telemetry.refAvailable
                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-300'
                  : 'bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-300'
              }`}
            >
              {telemetry.refAvailable ? 'Referensi Aktif' : 'Belum Tersedia'}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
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
                className="p-3 rounded-xl bg-gray-50 dark:bg-gray-900/50 border border-gray-100 dark:border-gray-700 text-center"
              >
                <div className="text-xs font-bold text-gray-500 dark:text-gray-400">{item.label}</div>
                <div className="text-xl font-extrabold font-mono mt-1 text-gray-900 dark:text-white">
                  {formatVal(item.val, item.dec)}
                </div>
                <div className="text-[11px] text-gray-400">{item.unit}</div>
              </div>
            ))}
          </div>
        </section>

        {/* Section 3: Session History Table + CSV Export */}
        <section className="bg-white dark:bg-gray-800 rounded-2xl p-5 border border-gray-200 dark:border-gray-700">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h2 className="text-sm font-bold uppercase tracking-wider text-gray-800 dark:text-gray-200">
                Tabel Pengukuran Sesi Ini ({history.length} baris)
              </h2>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Diperbarui otomatis setiap menerima pesan <code className="font-mono">awg/sensor/mq135/json</code>
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={handleExportCsv}
                className="px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold transition"
              >
                Ekspor CSV
              </button>
              <button
                onClick={() => setHistory([])}
                className="px-3 py-1.5 rounded-lg bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-xs font-medium"
              >
                Bersihkan
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400 font-semibold">
                  <th className="py-2 px-2">Waktu</th>
                  <th className="py-2 px-2">ADC</th>
                  <th className="py-2 px-2">Tegangan(V)</th>
                  <th className="py-2 px-2">Rs(kΩ)</th>
                  <th className="py-2 px-2">Ro(kΩ)</th>
                  <th className="py-2 px-2">Rs/Ro</th>
                  <th className="py-2 px-2">PPM</th>
                  <th className="py-2 px-2">HCHO</th>
                  <th className="py-2 px-2">TVOC</th>
                  <th className="py-2 px-2">PM2.5</th>
                  <th className="py-2 px-2">PM10</th>
                  <th className="py-2 px-2">CO</th>
                  <th className="py-2 px-2">CO2</th>
                </tr>
              </thead>
              <tbody className="font-mono divide-y divide-gray-100 dark:divide-gray-700/60">
                {history.length === 0 ? (
                  <tr>
                    <td colSpan={13} className="py-6 text-center font-sans text-gray-400 italic">
                      Menunggu paket data dari topik awg/sensor/mq135/json...
                    </td>
                  </tr>
                ) : (
                  history.slice(0, 20).map((row) => (
                    <tr key={row.id} className="hover:bg-gray-50 dark:hover:bg-gray-700/40">
                      <td className="py-1.5 px-2 whitespace-nowrap">{row.time}</td>
                      <td className="py-1.5 px-2">{row.adc ?? 'NA'}</td>
                      <td className="py-1.5 px-2">{formatVal(row.voltage, 3)}</td>
                      <td className="py-1.5 px-2">{formatVal(row.rs, 3)}</td>
                      <td className="py-1.5 px-2">{formatVal(row.ro, 3)}</td>
                      <td className="py-1.5 px-2 font-semibold text-teal-600 dark:text-teal-400">{formatVal(row.ratio, 3)}</td>
                      <td className="py-1.5 px-2">{formatVal(row.ppm, 1)}</td>
                      <td className="py-1.5 px-2">{formatVal(row.hcho, 3)}</td>
                      <td className="py-1.5 px-2">{formatVal(row.tvoc, 3)}</td>
                      <td className="py-1.5 px-2">{formatVal(row.pm25, 2)}</td>
                      <td className="py-1.5 px-2">{formatVal(row.pm10, 2)}</td>
                      <td className="py-1.5 px-2">{formatVal(row.co, 2)}</td>
                      <td className="py-1.5 px-2">{formatVal(row.co2, 2)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Section 4: Live MQTT Log */}
        <section className="bg-white dark:bg-gray-800 rounded-2xl p-5 border border-gray-200 dark:border-gray-700">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-bold uppercase tracking-wider text-gray-800 dark:text-gray-200">
              Live Log MQTT Kualitas Udara
            </h2>
            <button
              onClick={() => setLogs([])}
              className="text-xs text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
            >
              Bersihkan Log
            </button>
          </div>
          <div className="bg-gray-900 text-green-400 font-mono text-xs rounded-lg p-3 h-56 overflow-y-auto space-y-1">
            {logs.length === 0 ? (
              <div className="text-gray-500 italic py-4 text-center">
                Menunggu data MQTT dari MQ-135...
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
          <div className="mt-2 flex justify-between text-[11px] text-gray-500 dark:text-gray-400">
            <span>Broker: {activeBroker || primaryBroker}</span>
            <span>Log aktif: {logs.length}</span>
          </div>
        </section>
      </main>
    </div>
  )
}
