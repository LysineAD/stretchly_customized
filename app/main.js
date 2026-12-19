import {
  app, nativeTheme, BrowserWindow, Menu, ipcMain,
  screen, shell, dialog, globalShortcut, Tray,
  powerMonitor
} from 'electron'
import { EventEmitter } from 'node:events'
import { readFile, writeFile, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'path'
import { resolveLocalImage } from './utils/imageResolver.js'
import { fileURLToPath } from 'url'
import i18next from 'i18next'
import Backend from 'i18next-fs-backend'
import log from 'electron-log/main.js'
import Store from 'electron-store'
import humanizeDuration from 'humanize-duration'
import { DateTime } from 'luxon'

import {
  canPostpone, canSkip, formatTimeRemaining,
  minutesRemaining, insideWindowsStore, insideFlatpak, insideSnap, insideWindowsPortable,
  getLinuxDisplayBackend
} from './utils/utils.js'
import IdeasLoader from './utils/ideasLoader.js'
import BreaksPlanner from './breaksPlanner.js'
import BreakStatistics from './utils/breakStatistics.js'
import StatisticsFile from './utils/statisticsFile.js'
import { breakDebtRate } from './utils/breakDebt.js'
import AppIcon from './utils/appIcon.js'
import { UntilMorning } from './utils/untilMorning.js'
import AutostartManager from './utils/autostartManager.js'
import Command from './utils/commands.js'
import { registerBreakShortcuts } from './utils/breakShortcuts.js'
import defaultSettings from './utils/defaultSettings.js'
import StatusMessages from './utils/statusMessages.js'
import DisplayManager from './utils/displayManager.js'
import BreakStartController from './utils/breakStartController.js'
import BreakActionShortcut from './utils/breakActionShortcut.js'
import { getCompactBreakBounds, setBreakDisplayMode } from './utils/breakDisplaySettings.js'
import { configureBreakWindowPresentation, registerBreakWindowPresentationHandlers, updateBreakClickThrough, whenBreakWindowReady } from './utils/breakWindowPresentation.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

registerBreakWindowPresentationHandlers()

let handlingUncaughtException = false
process.on('uncaughtException', (err, _) => {
  log.error(err)
  if (handlingUncaughtException) {
    return
  }
  handlingUncaughtException = true
  const dialogOpts = {
    type: 'error',
    title: 'Stretchly',
    message: 'An error occurred while running Stretchly and it will now quit. To report the issue, click Report.',
    buttons: ['Report', 'OK']
  }
  dialog.showMessageBox(dialogOpts).then(async (returnValue) => {
    if (returnValue.response === 0) {
      try {
        await shell.openExternal('https://github.com/hovancik/stretchly/issues')
      } catch (error) {
        log.error(error)
      }
    }
  }).catch((error) => {
    log.error(error)
  }).finally(() => {
    app.exit(1)
  })
})

nativeTheme.on('updated', function theThemeHasChanged () {
  if (!gotTheLock) {
    return
  }
  updateTray()
})

let microbreakIdeas
let breakIdeas
let breakPlanner
let statistics = null
let statisticsFile = null
let statisticsCheckpoint = null
let statisticsQuitFlush = false
let statisticsQuitPending = false
let statisticsCache = null
let appIcon = null
let autostartManager = null
let displayManager = null
let processWin = null
let microbreakWins = null
let breakWins = null
let extendedBreakWins = null
let preferencesWin = null
let welcomeWin = null
let contributorPreferencesWin = null
let syncPreferencesWin = null
let myStretchlyWin = null
let settings
let pausedForSuspendOrLock = false
let nextIdea = null
let danger = 0
let updateChecker
let currentTrayIconPath = null
let currentTrayMenuTemplate = null
let trayUpdateIntervalObj = null
const breakStartController = new BreakStartController()
const breakActionShortcut = new BreakActionShortcut(globalShortcut)
const largerBreakShortcut = new BreakActionShortcut(globalShortcut)
const breakNotices = new Set()
let pendingNoticeType = null
let isQuitting = false
let endBreakShortcutSupported

if (insideWindowsPortable()) {
  const portableDataPath = join(process.env.PORTABLE_EXECUTABLE_DIR, 'Data')
  if (!existsSync(portableDataPath)) {
    mkdirSync(portableDataPath, { recursive: true })
  }
  app.setPath('userData', portableDataPath)
}

log.initialize({ preload: true })

// Match the appId the installer stamps onto the shortcut so notifications show Stretchly.
// Skip the Store build (OS-assigned AUMID) and unpackaged dev runs.
if (process.platform === 'win32' && !insideWindowsStore() && app.isPackaged) {
  app.setAppUserModelId('net.hovancik.stretchly')
}

const global = {
  isNewVersion: false,
  isContributor: false
}

ipcMain.on('set-global-value', (event, name, value) => {
  global[name] = value
})

ipcMain.handle('get-global-value', (event, name) => {
  return global[name]
})

const commandLineArguments = process.argv
  .slice(app.isPackaged ? 1 : 2)

const gotTheLock = app.requestSingleInstanceLock(commandLineArguments)

if (!gotTheLock) {
  const cmd = new Command(commandLineArguments, app.getVersion(), false)
  cmd.runOrForward()
  app.quit()
} else {
  app.on('second-instance', (event, commandLine, workingDirectory, commandLineArguments) => {
    log.info(`Stretchly: arguments received from second instance: ${commandLineArguments}`)
    const cmd = new Command(commandLineArguments, app.getVersion())

    if (!cmd.hasSupportedCommand) {
      return
    }

    if (!cmd.checkInMain()) {
      log.info(`Stretchly: command '${cmd.command}' executed in second instance, dropped in main instance`)
      return
    }

    switch (cmd.command) {
      case 'reset':
        log.info('Stretchly: resetting breaks (requested by second instance)')
        resetBreaks()
        break

      case 'mini': {
        log.info('Stretchly: skip to Mini break (requested by second instance)')
        const delay = cmd.waitToMs()
        if (delay === -1) {
          log.error('Stretchly: error parsing wait interval to ms because of invalid value')
          return
        }
        if (cmd.options.title) nextIdea = cmd.options.title
        if (!cmd.options.noskip || delay) skipToMicrobreak(delay)
        break
      }

      case 'long': {
        log.info('Stretchly: skip to Long break (requested by second instance)')
        const delay = cmd.waitToMs()
        if (delay === -1) {
          log.error('Stretchly: error parsing wait interval to ms because of invalid value')
          return
        }
        nextIdea = [cmd.options.title ? cmd.options.title : null, cmd.options.text ? cmd.options.text : null]
        if (!cmd.options.noskip || delay) skipToBreak(delay)
        break
      }

      case 'resume':
        log.info('Stretchly: resume Breaks (requested by second instance)')
        if (breakPlanner.isPaused) resumeBreaks(false)
        break

      case 'toggle':
        log.info('Stretchly: toggle Breaks (requested by second instance)')
        if (breakPlanner.isPaused) resumeBreaks(false)
        else pauseBreaks(1)
        break

      case 'pause': {
        log.info('Stretchly: pause Breaks (requested by second instance)')
        const duration = cmd.durationToMs(settings)
        // -1 indicates an invalid value
        if (duration === -1) {
          log.error('Stretchly: error when parsing duration to ms because of invalid value')
          return
        }
        pauseBreaks(duration)
        break
      }

      case 'preferences':
        log.info('Stretchly: open Preferences window (requested by second instance)')
        createPreferencesWindow()
        break
    }
  })
}

app.on('ready', initialize)
app.on('window-all-closed', () => {
  // do nothing, so app wont get closed
})
app.on('before-quit', event => {
  if (statistics && !statisticsQuitFlush) {
    event.preventDefault()
    if (statisticsQuitPending) return
    statisticsQuitPending = true
    clearInterval(statisticsCheckpoint)
    statisticsFile.schedule(() => statistics.serialize())
    statisticsFile.flush().finally(() => { statisticsQuitFlush = true; app.quit() })
    return
  }
  isQuitting = true
  breakStartController.clear()
  globalShortcut.unregisterAll()
  if (autostartManager) autostartManager.disconnect()
  if (processWin && !processWin.isDestroyed()) {
    processWin.destroy()
    processWin = null
  }
})

async function initialize (isAppStart = true) {
  if (!gotTheLock) {
    return
  }
  // TODO maybe we should not reinitialize but handle everything when we save new values for preferences
  log.info(`Stretchly: ${isAppStart ? '' : 're'}initializing...`)
  const linuxDisplayBackend = getLinuxDisplayBackend(
    app.commandLine.getSwitchValue('ozone-platform')
  )
  // TODO: Re-enable when Electron can unregister individual Wayland portal shortcuts.
  endBreakShortcutSupported = linuxDisplayBackend !== 'wayland'
  if (isAppStart && !endBreakShortcutSupported) {
    log.info('Stretchly: end break shortcut disabled on native Wayland')
  }

  EventEmitter.setMaxListeners(200) // for watching Store changes
  if (!settings) {
    settings = new Store({
      defaults: defaultSettings,
      beforeEachMigration: (store, context) => {
        log.info(`Stretchly: migrating preferences from Stretchly v${context.fromVersion} to v${context.toVersion}`)
      },
      migrations: {
        '1.13.0': store => {
          if (store.has('pauseBreaksShortcut')) {
            store.set('pauseBreaksToggleShortcut', store.get('pauseBreaksShortcut'))
            log.info(`Stretchly: settings pauseBreaksToggleShortcut to "${store.get('pauseBreaksShortcut')}"`)
            store.delete('pauseBreaksShortcut')
            log.info('Stretchly: removing pauseBreaksShortcut')
          } else {
            log.info('Stretchly: not migrating pauseBreaksShortcut')
          }
          if (store.has('pauseBreaksShortcut')) {
            store.delete('resumeBreaksShortcut')
            log.info('Stretchly: removing resumeBreaksShortcut')
          }
        },
        '1.17.0': store => {
          if (store.has('showBreakActionsInStrictMode')) {
            store.set('showTrayMenuInStrictMode', store.get('showBreakActionsInStrictMode'))
            log.info(`Stretchly: settings showTrayMenuInStrictMode to "${store.get('showBreakActionsInStrictMode')}"`)
            store.delete('showBreakActionsInStrictMode')
            log.info('Stretchly: removing showBreakActionsInStrictMode')
          } else {
            log.info('Stretchly: not migrating showBreakActionsInStrictMode')
          }
        },
        '1.18.2': store => {
          if (insideFlatpak() || insideWindowsStore() || insideSnap()) {
            if (!store.get('disableAppUpdateFeatures')) {
              store.set('disableAppUpdateFeatures', true)
              log.info('Stretchly: setting disableAppUpdateFeatures to true because we are in Flatpak/Windows Store/Snap build')
            }
          }
        },
        '1.19.0': store => {
          if (store.has('audio')) {
            const legacyAudio = store.get('audio')
            store.set('longBreakAudio', legacyAudio)
            log.info(`Stretchly: migrating audio to longBreakAudio with value "${legacyAudio}"`)
            store.delete('audio')
            log.info('Stretchly: removing audio')
          } else {
            log.info('Stretchly: not migrating audio to longBreakAudio')
          }
          if (store.has('microbreakStartSoundPlaying')) {
            const val = store.get('microbreakStartSoundPlaying') ? store.get('miniBreakAudio') : 'silence'
            store.set('miniBreakStartSound', val)
            log.info(`Stretchly: migrating microbreakStartSoundPlaying to miniBreakStartSound with value "${val}"`)
            store.delete('microbreakStartSoundPlaying')
            log.info('Stretchly: removing microbreakStartSoundPlaying')
          } else {
            log.info('Stretchly: not migrating microbreakStartSoundPlaying')
          }
          if (store.has('breakStartSoundPlaying')) {
            const val = store.get('breakStartSoundPlaying') ? store.get('longBreakAudio') : 'silence'
            store.set('longBreakStartSound', val)
            log.info(`Stretchly: migrating breakStartSoundPlaying to longBreakStartSound with value "${val}"`)
            store.delete('breakStartSoundPlaying')
            log.info('Stretchly: removing breakStartSoundPlaying')
          } else {
            log.info('Stretchly: not migrating breakStartSoundPlaying')
          }
        },
        '1.20.0': store => {
          if (store.has('timeToBreakInTray')) {
            if (store.get('timeToBreakInTray')) {
              store.set('trayIconStyle', 'time')
              log.info('Stretchly: migrating timeToBreakInTray to trayIconStyle="time"')
            } else {
              store.set('trayIconStyle', 'default')
              log.info('Stretchly: migrating tray settings to trayIconStyle="default"')
            }
            store.delete('timeToBreakInTray')
          }
        },
        '1.22.0': store => {
          if (store.has('useMonochromeInvertedTrayIcon')) {
            if (store.get('useMonochromeInvertedTrayIcon')) {
              store.set('trayIconThemeSource', 'dark')
              log.info('Stretchly: migrating useMonochromeInvertedTrayIcon to trayIconThemeSource="dark"')
            } else {
              store.set('trayIconThemeSource', 'system')
              log.info('Stretchly: migrating useMonochromeInvertedTrayIcon to trayIconThemeSource="system"')
            }
            store.delete('useMonochromeInvertedTrayIcon')
          } else {
            log.info('Stretchly: not migrating useMonochromeInvertedTrayIcon')
          }
          if (store.get('appExclusionsCheckInterval') === 1000) {
            store.set('appExclusionsCheckInterval', 2000)
            log.info('Stretchly: migrating appExclusionsCheckInterval from 1000 to 2000')
          } else {
            log.info('Stretchly: not migrating appExclusionsCheckInterval')
          }
        }
      },
      watch: true
    })
    log.info('Stretchly: loading preferences')
    Store.initRenderer()
    Object.entries(settings.store).forEach(([key, _]) => {
      settings.onDidChange(key, (newValue, oldValue) => {
        log.info(`Stretchly: setting '${key}' to '${JSON.stringify(newValue)}' (was '${JSON.stringify(oldValue)}')`)
      })
    })
  }
  if (!statistics) {
    let reportedStorageError = false
    statisticsFile = new StatisticsFile(join(app.getPath('userData'), 'stretchly-statistics.json'), error => {
      if (!reportedStorageError) log.warn('Stretchly: statistics could not be saved', error.message)
      reportedStorageError = true
    })
    statistics = new BreakStatistics({
      data: await statisticsFile.load(),
      debtRate: () => breakDebtRate(settings),
      debtSettings: () => {
        const longInterval = settings.get('microbreakInterval') * (settings.get('breakInterval') + 1)
        return {
          longInterval,
          cycleInterval: longInterval * (settings.get('extendedBreak') ? settings.get('extendedBreakInterval') : 1),
          longDuration: settings.get('breakDuration'),
          extendedDuration: settings.get('extendedBreak') ? settings.get('extendedBreakDuration') : 0
        }
      },
      onChange: () => {
        statisticsCache = null
        statisticsFile.schedule(() => statistics.serialize())
      }
    })
    statisticsFile.schedule(() => statistics.serialize())
    await statisticsFile.flush()
    statisticsCheckpoint = setInterval(() => statisticsFile.schedule(() => statistics.serialize()), 300000)
    statisticsCheckpoint.unref()
  }
  if (!breakPlanner) {
    breakPlanner = new BreaksPlanner(settings)
    breakPlanner.on('scheduleChanged', updateBreakDebtForecast)
    breakPlanner.on('pendingBreak', showBreakNotice)
    breakPlanner.on('closeNotice', closeBreakNotice)
    breakPlanner.on('launchBreak', due => {
      closeBreakNotice()
      statistics.chargeLateStart(due)
    })
    breakPlanner.on('startMicrobreak', startMicrobreak)
    breakPlanner.on('finishMicrobreak', (shouldPlaySound, shouldPlanNext) => {
      if (settings.get('miniBreakManualFinish')) {
        enterMiniBreakManualContinuation(shouldPlaySound)
        return
      }
      decreaseDanger(1)
      finishMicrobreak(shouldPlaySound, shouldPlanNext)
    })
    breakPlanner.on('startBreak', immediate => startBreak('long', immediate))
    breakPlanner.on('startExtendedBreak', immediate => startBreak('extended', immediate))
    breakPlanner.on('finishBreak', (shouldPlaySound, shouldPlanNext) => {
      if (settings.get('longBreakManualFinish')) {
        enterLongBreakManualContinuation(shouldPlaySound)
        return
      }
      decreaseDanger(2)
      finishBreak(shouldPlaySound, shouldPlanNext)
    })
    breakPlanner.on('finishExtendedBreak', (shouldPlaySound, shouldPlanNext) => {
      if (settings.get('extendedBreakManualFinish')) {
        enterExtendedBreakManualContinuation(shouldPlaySound)
        return
      }
      decreaseDanger(2)
      finishExtendedBreak(shouldPlaySound, shouldPlanNext)
    })
    breakPlanner.naturalBreaksManager.on('idleTimeObserved', (idleTime, _previous, at) => {
      const { short, long } = breakPlanner.naturalBreaksManager.thresholds
      statistics.observeIdle(idleTime, Math.min(short, long), at)
    })
    breakPlanner.on('idleRecoveryStarted', () => {
      closeBreakNotice()
      breakStartController.pause()
    })
    breakPlanner.on('idleCaptured', period => {
      const next = breakPlanner.largerBreaks(3)
      statistics.advance()
      period.debtDurations = next.map(entry => entry.duration)
      statistics.debt.shares(period.debtDurations)
    })
    breakPlanner.on('idleSessionReset', () => {
      statistics.session.finishIdleSession()
      statistics.debt.replan()
      statistics.onChange()
    })
    breakPlanner.on('resumeWaitingBreak', () => breakStartController.resume())
    breakPlanner.on('closeForIdle', ({ completed, idleTime }) => {
      if (idleTime) statistics.observeIdle(idleTime, breakPlanner.naturalBreaksManager.thresholds.short)
      if (microbreakWins) microbreakWins = breakComplete(false, microbreakWins, 'mini')
      if (breakWins) breakWins = breakComplete(false, breakWins, 'long')
      if (extendedBreakWins) extendedBreakWins = breakComplete(false, extendedBreakWins, 'long')
      statistics.finish(completed, { idle: true })
    })
    breakPlanner.on('idleDebtRecovery', ({ period, idleTime, fulfilled, reset }) => {
      if (period.type && (!period.completed || period.fulfilledWhileIdle)) {
        const type = period.type === 'extendedBreak' ? 'extended' : 'long'
        const duration = settings.get(period.type + 'Duration')
        const assigned = statistics.debt.shares(period.debtDurations)[0] || 0
        statistics.idleRecovery(type, idleTime, duration, assigned, fulfilled || (reset && type === 'extended'))
      }
      if (reset) statistics.session.finishIdleSession()
    })
    breakPlanner.on('idleRecoveryFinished', ({ fulfilled, reset }) => {
      if (fulfilled || reset) {
        statistics.cancel()
      }
      statistics.observeIdle(0, breakPlanner.naturalBreaksManager.thresholds.short)
    })
    for (const event of ['dndStarted', 'dndFinished', 'appExclusionStarted', 'appExclusionFinished']) {
      const manager = event.startsWith('dnd') ? breakPlanner.dndManager : breakPlanner.appExclusionsManager
      manager.on(event, updateStatisticsPause)
    }
    breakPlanner.on('resumeBreaks', () => { resumeBreaks() })
    breakPlanner.on('updateToolTip', function () {
      updateTray()
    })
    breakPlanner.nextBreak()
  } else {
    breakPlanner.clear()
    breakPlanner.appExclusionsManager.reinitialize(settings)
    breakPlanner.doNotDisturb(settings.get('monitorDnd'))
    breakPlanner.naturalBreaks(settings.get('naturalBreaks'))
    breakPlanner.nextBreak()
  }

  autostartManager = new AutostartManager({
    app,
    settings
  })

  if (!settings.get('_migratedOpenAtLogin')) {
    // one time migration with 1.20 or after
    settings.set('openAtLogin', await autostartManager.autoLaunchStatus())
    settings.set('_migratedOpenAtLogin', true)
    log.info('Stretchly: Migrated to openAtLogin')
  }

  const currentAutostartValue = await autostartManager.autoLaunchStatus()
  const openAtLogin = settings.get('openAtLogin')
  if (openAtLogin !== currentAutostartValue) {
    autostartManager.setAutostartEnabled(openAtLogin)
  }
  log.info(`Stretchly: attempting to set autostart to ${openAtLogin}`)

  const imagesDir = join(app.getPath('userData'), 'images')
  if (!existsSync(imagesDir)) {
    try {
      mkdirSync(imagesDir, { recursive: true })
    } catch (error) {
      log.error('Stretchly: error creating images directory', error)
    }
  }
  // Initialize portal early for Flatpak so it's ready when user opens preferences
  if (insideFlatpak()) {
    autostartManager.flatpakPortalManager.initialize().catch(err => {
      log.error('Stretchly: Failed to initialize portal manager during startup:', err)
    })
  }

  displayManager = new DisplayManager(settings)

  startI18next()
  startProcessWin()
  createWelcomeWindow()
  nativeTheme.themeSource = settings.get('themeSource')

  readFile(join(app.getPath('userData'), 'stamp'), 'utf8', (err, data) => {
    if (err) {
      return
    }
    if (DateTime.fromISO(data).month === DateTime.now().month) {
      global.isContributor = true
      log.info('Stretchly: Thanks for your contributions!')
      if (preferencesWin) {
        preferencesWin.webContents.send('enable-contributor-preferences')
      }
      updateTray()
    }
  })
  startPowerMonitoring()
  if (preferencesWin) {
    preferencesWin.webContents.send('renderSettings', settings.store)
  }
  if (welcomeWin) {
    welcomeWin.webContents.send('renderSettings', settings.store)
  }
  if (contributorPreferencesWin) {
    contributorPreferencesWin.webContents.send('renderSettings', settings.store)
  }
  globalShortcut.unregisterAll()

  registerBreakShortcuts({
    settings,
    log,
    globalShortcut,
    breakPlanner,
    functions: { pauseBreaks, resumeBreaks, skipToBreak, skipToMicrobreak, skipToExtendedBreak, resetBreaks }
  })
  if (!sameShortcut(settings.get('startLargerBreakShortcut'), settings.get('endBreakShortcut'))) {
    largerBreakShortcut.configure(settings.get('startLargerBreakShortcut'), startNextBreak)
  }

  updateTray()
}

function startI18next () {
  i18next
    .use(Backend)
    .init({
      lng: settings.get('language'),
      fallbackLng: 'en',
      debug: !app.isPackaged,
      backend: {
        loadPath: join(__dirname, '/locales/{{lng}}.json'),
        jsonIndent: 2
      }
    }, function (err, t) {
      if (err) {
        log.error(err.stack)
      }
    })
}

i18next.on('languageChanged', () => {
  if (welcomeWin) {
    welcomeWin.webContents.send('translate')
  }
  if (preferencesWin) {
    preferencesWin.webContents.send('translate')
  }
  updateTray()
  loadIdeas()
})

function updateStatisticsPause () {
  if (!statistics || breakPlanner._isFinishingBreak) return
  if (breakPlanner.isPaused || breakPlanner.dndManager.isOnDnd || breakPlanner.appExclusionsManager.isSchedulerCleared) {
    statistics.pause()
  } else if (statistics.mode === 'paused') statistics.resume()
}

function onSuspendOrLock () {
  log.info('System: suspend or lock')
  statistics?.suspend()
  if (settings.get('pauseForSuspendOrLock')) {
    if (breakPlanner.isPaused || breakPlanner.dndManager.isOnDnd ||
      breakPlanner.naturalBreaksManager.isSchedulerCleared ||
      breakPlanner.appExclusionsManager.isSchedulerCleared) {
      log.info('Stretchly: not pausing for suspendOrLock because paused already')
    } else {
      pausedForSuspendOrLock = true
      pauseBreaks(1)
      updateTray()
    }
  } else {
    log.info('Stretchly: not pausing for suspendOrLock because setting is disabled')
  }
}

function onResumeOrUnlock () {
  log.info('System: resume or unlock')
  if (pausedForSuspendOrLock) {
    pausedForSuspendOrLock = false
    resumeBreaks(false)
  } else {
    // correct the planner for the time spent in suspend
    breakPlanner.correctScheduler()
  }
  if (!breakPlanner.isPaused && !breakPlanner.dndManager.isOnDnd && !breakPlanner.appExclusionsManager.isSchedulerCleared) statistics?.resume()
  updateTray()
}

function startPowerMonitoring () {
  powerMonitor.removeListener('suspend', onSuspendOrLock)
  powerMonitor.removeListener('lock-screen', onSuspendOrLock)
  powerMonitor.removeListener('resume', onResumeOrUnlock)
  powerMonitor.removeListener('unlock-screen', onResumeOrUnlock)
  powerMonitor.on('suspend', onSuspendOrLock)
  powerMonitor.on('lock-screen', onSuspendOrLock)
  powerMonitor.on('resume', onResumeOrUnlock)
  powerMonitor.on('unlock-screen', onResumeOrUnlock)
}

function closeWindows (windowArray) {
  for (const window of windowArray) {
    if (!window || window.isDestroyed()) {
      continue
    }

    window.hide()
    if (windowArray[0] === window) {
      ipcMain.removeHandler('send-long-break-data')
      ipcMain.removeHandler('send-mini-break-data')
      ipcMain.removeHandler('send-extended-break-data')
    }

    // Use destroy() for immediate, guaranteed cleanup on all platforms
    window.destroy()
  }
  return null
}

function trayIconUseDarkColors () {
  const source = settings.get('trayIconThemeSource')
  if (source === 'light') return false
  if (source === 'dark') return true
  if (process.platform === 'win32') return nativeTheme.shouldUseDarkColorsForSystemIntegratedUI
  return nativeTheme.shouldUseDarkColors
}

function trayIconPath () {
  const useDarkColors = trayIconUseDarkColors()
  const params = {
    paused:
      breakPlanner.isPaused ||
      breakPlanner.dndManager.isOnDnd ||
      breakPlanner.naturalBreaksManager.isSchedulerCleared ||
      breakPlanner.appExclusionsManager.isSchedulerCleared,
    monochrome: settings.get('useMonochromeTrayIcon'),
    inverted: useDarkColors,
    darkMode: useDarkColors,
    platform: process.platform,
    trayIconStyle: settings.get('trayIconStyle'),
    timeToBreak: minutesRemaining(breakPlanner.timeToNextBreak),
    percentage: breakPlanner.progressPercentage,
    reference: breakPlanner.scheduler.reference
  }
  const trayIconFileName = new AppIcon(params).trayIconFileName
  const pathToTrayIcon = join(__dirname, '/images/app-icons/', trayIconFileName)
  return pathToTrayIcon
}

function windowIconPath () {
  const params = {
    darkMode: nativeTheme.shouldUseDarkColors
  }
  const windowIconFileName = new AppIcon(params).windowIconFileName
  return join(__dirname, '/images/app-icons', windowIconFileName)
}

function startProcessWin () {
  if (processWin) {
    planVersionCheck()
    return
  }
  const modalPath = 'file://' + join(__dirname, '/process.html')

  processWin = new BrowserWindow({
    show: false,
    autoHideMenuBar: true,
    backgroundThrottling: false,
    webPreferences: {
      preload: join(__dirname, './process-preload.mjs'),
      sandbox: false
    }
  })
  processWin.webContents.loadURL(modalPath)
  processWin.webContents.once('ready-to-show', () => {
    planVersionCheck()
  })
}

function createWelcomeWindow (isAppStart = true) {
  if (settings.get('isFirstRun') && isAppStart) {
    const modalPath = 'file://' + join(__dirname, '/welcome.html')
    welcomeWin = new BrowserWindow({
      x: displayManager.getDisplayX(-1, 1000),
      y: displayManager.getDisplayY(-1, 750),
      width: 1000,
      height: 750,
      show: false,
      autoHideMenuBar: true,
      icon: windowIconPath(),
      backgroundColor: 'EDEDED',
      webPreferences: {
        preload: join(__dirname, './welcome-preload.mjs'),
        sandbox: false
      }
    })
    welcomeWin.webContents.loadURL(modalPath)
    welcomeWin.once('ready-to-show', () => {
      welcomeWin.center()
      welcomeWin.show()
    })
    welcomeWin.once('closed', () => {
      welcomeWin = null
    })
  }
}

function createContributorSettingsWindow () {
  if (contributorPreferencesWin) {
    contributorPreferencesWin.show()
    return
  }
  const modalPath = 'file://' + join(__dirname, '/contributor-preferences.html')
  contributorPreferencesWin = new BrowserWindow({
    x: displayManager.getDisplayX(-1, 735),
    y: displayManager.getDisplayY(),
    width: 735,
    show: false,
    autoHideMenuBar: true,
    icon: windowIconPath(),
    backgroundColor: 'EDEDED',
    webPreferences: {
      preload: join(__dirname, './contributor-preferences-preload.mjs'),
      sandbox: false
    }
  })
  contributorPreferencesWin.webContents.loadURL(modalPath)
  contributorPreferencesWin.once('ready-to-show', () => {
    contributorPreferencesWin.center()
    contributorPreferencesWin.show()
  })
  contributorPreferencesWin.once('closed', () => {
    contributorPreferencesWin = null
  })
}

function createSyncPreferencesWindow () {
  if (syncPreferencesWin) {
    syncPreferencesWin.show()
    return
  }

  const syncPreferencesUrl = 'https://my.stretchly.net/app/v1/sync'
  syncPreferencesWin = new BrowserWindow({
    show: false,
    autoHideMenuBar: true,
    width: 1000,
    height: 700,
    icon: windowIconPath(),
    x: displayManager.getDisplayX(),
    y: displayManager.getDisplayY(),
    backgroundColor: 'whitesmoke',
    webPreferences: {
      preload: join(__dirname, './electron-bridge.mjs'),
      sandbox: false
    }
  })
  syncPreferencesWin.webContents.loadURL(syncPreferencesUrl)

  syncPreferencesWin.once('closed', () => {
    syncPreferencesWin = null
  })

  syncPreferencesWin.once('ready-to-show', () => {
    syncPreferencesWin.center()
    syncPreferencesWin.show()
  })
}

function planVersionCheck (seconds = 1) {
  if (settings.get('disableAppUpdateFeatures')) return
  if (updateChecker) {
    clearTimeout(updateChecker)
    updateChecker = null
  }
  updateChecker = setTimeout(checkVersion, seconds * 1000)
}

function checkVersion () {
  if (settings.get('disableAppUpdateFeatures')) return
  if (settings.get('checkNewVersion')) {
    processWin.webContents.send('check-version',
      `v${app.getVersion()}`,
      settings.get('notifyNewVersion'),
      settings.get('silentNotifications')
    )
    planVersionCheck(3600 * 48)
  }
}

function closeBreakNotice () {
  if (!pendingNoticeType) return
  pendingNoticeType = null
  screen.off('display-added', refreshBreakNotices)
  screen.off('display-removed', refreshBreakNotices)
  screen.off('display-metrics-changed', refreshBreakNotices)
  const previous = [...breakNotices]
  breakNotices.clear()
  for (const notice of previous) {
    if (!notice.isDestroyed()) notice.close()
  }
}

function refreshBreakNotices () {
  if (pendingNoticeType) showBreakNotice(pendingNoticeType, false)
}

function showBreakNotice (type, sweep = true) {
  closeBreakNotice()
  pendingNoticeType = type
  screen.on('display-added', refreshBreakNotices)
  screen.on('display-removed', refreshBreakNotices)
  screen.on('display-metrics-changed', refreshBreakNotices)
  const saved = settings.get('bubbleSweepDuration')
  const duration = Number.isInteger(saved) && saved >= 0 && saved <= 3000 ? saved : defaultSettings.bubbleSweepDuration
  for (const display of screen.getAllDisplays()) {
    createBreakNotice(type, display.workArea, sweep ? duration : 0)
  }
}

function createBreakNotice (type, { x, y, width }, duration) {
  const bubble = { x: x + 12, y: y + 12, width: 54, height: 46 }
  const notice = new BrowserWindow({
    ...bubble,
    width: duration ? Math.max(bubble.width, width - 24) : bubble.width,
    show: false,
    frame: false,
    transparent: true,
    focusable: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    webPreferences: { sandbox: true, preload: join(__dirname, 'pending-preload.cjs') }
  })
  breakNotices.add(notice)
  const raiseNotice = () => {
    if (!breakNotices.has(notice) || notice.isDestroyed()) return
    notice.setAlwaysOnTop(true, 'screen-saver')
    notice.moveTop()
  }
  notice.once('closed', () => {
    breakNotices.delete(notice)
  })
  let sweeping = duration > 0
  if (sweeping) notice.setIgnoreMouseEvents(true, { forward: true })
  notice.webContents.once('did-finish-load', () => {
    if (!breakNotices.has(notice)) return
    notice.showInactive()
    raiseNotice()
    if (sweeping) notice.webContents.send('sweep')
  })
  const ipc = notice.webContents.ipc
  let rippling = false
  ipc.on('corner-ripple', (_, active) => {
    if (!breakNotices.has(notice) || sweeping) return
    rippling = active
    notice.setBounds(active ? { ...bubble, width: 254, height: 250 } : bubble)
    raiseNotice()
    const pointer = screen.getCursorScreenPoint()
    const over = pointer.x >= bubble.x && pointer.x < bubble.x + bubble.width &&
      pointer.y >= bubble.y && pointer.y < bubble.y + bubble.height
    notice.setIgnoreMouseEvents(active && !over, { forward: true })
  })
  ipc.on('notice-hover', (_, over) => {
    if ((sweeping || rippling) && breakNotices.has(notice)) notice.setIgnoreMouseEvents(!over, { forward: true })
  })
  ipc.once('sweep-finished', () => {
    if (!breakNotices.has(notice)) return
    sweeping = false
    notice.setBounds(bubble)
    raiseNotice()
    notice.setIgnoreMouseEvents(false)
  })
  ipc.on('start-pending-break', () => {
    if (breakNotices.has(notice)) startNextBreak()
  })
  notice.loadFile(join(__dirname, 'pending.html'), { query: { type, duration: String(duration) } }).catch(error => {
    if (!notice.isDestroyed()) log.warn('Stretchly: break notice could not be shown', error.message)
  })
}

function startNextBreak () {
  if (!microbreakWins && !breakWins && !extendedBreakWins) breakPlanner.startNextBreak()
}

function getBlurredBackgroundWindowOptions () {
  if (!settings.get('blurredBackground')) {
    return {}
  }

  switch (process.platform) {
    case 'darwin':
      return {
        vibrancy: 'hud',
        visualEffectState: 'active'
      }
    default:
      return {}
  }
}

function startMicrobreak (immediate = false) {
  // don't start another break if break running
  if (microbreakWins) {
    log.warn('Stretchly: Mini break already running, not starting Mini break')
    return
  }

  if (settings.get('manualBreakStart') && (breakWins || extendedBreakWins)) return
  const manualStart = immediate || settings.get('manualBreakStart') || breakPlanner.postponedReminder
  const breakDuration = settings.get('microbreakDuration')
  const strictMode = settings.get('microbreakStrictMode')
  const postponableDurationPercent = settings.get('microbreakPostponableDurationPercent')
  const postponable = settings.get('microbreakPostpone')
  const showBreaksAsRegularWindows = settings.get('showBreaksAsRegularWindows') && !settings.get('compactBreaks')
  const fullscreen = settings.get('fullscreen') && !settings.get('compactBreaks')

  statistics.offer({ type: 'mini' })
  breakPlanner.markBreakWindowOpened()
  const automaticStarted = Date.now()
  const modalPath = 'file://' + join(__dirname, '/microbreak.html')
  microbreakWins = []
  const startSession = manualStart
    ? breakStartController.wait('mini', microbreakWins, () => {
      statistics.start('mini', breakDuration)
      breakPlanner.emit('microbreakStarted', true)
      updateTray()
    }, settings.get('miniBreakAutoStartDelay'), breakPlanner.postponedReminder ? null : breakPlanner.breakDueAt)
    : null
  if (manualStart) breakPlanner.waitForBreakStart('mini')

  const idea = nextIdea || (settings.get('ideas') ? microbreakIdeas.randomElement : [''])
  nextIdea = null

  if (!settings.get('silentNotifications')) {
    const sound = settings.get('miniBreakStartSound')
    if (sound !== 'silence') {
      processWin.webContents.send('play-sound', sound, settings.get('volume'))
    }
  }

  ipcMain.handle('send-mini-break-data', (event) => {
    const startTime = startSession ? startSession.started : automaticStarted
    const shortcut = settings.get('endBreakShortcut')
    if (shortcut && endBreakShortcutSupported) {
      breakActionShortcut.configure(shortcut, () => {
        if (startSession && startSession.started === null) {
          breakStartController.start('mini')
          return
        }
        log.info('Stretchly: end break shortcut pressed during Mini break')
        const countdownStart = startSession ? startSession.started : startTime
        const passedPercent = countdownStart === null ? 0 : (Date.now() - countdownStart) / breakDuration * 100
        if (passedPercent >= 100) {
          decreaseDanger(1)
          finishMicrobreak(false)
          return
        }
        if (canPostpone(postponable, passedPercent, postponableDurationPercent)) {
          postponeMicrobreak()
        } else if (canSkip(strictMode, postponable, passedPercent, postponableDurationPercent)) {
          increaseDanger(1)
          finishMicrobreak(false)
        }
      })
    }
    return [idea, startTime, breakDuration, strictMode,
      postponable, postponableDurationPercent,
      calculateBackgroundColor(settings.get('miniBreakColor')), danger, settings.get('breakHealthMode'), startSession?.deadline ?? null]
  })

  const contentDisplayId = displayManager.getContentDisplayId()
  const useContentScreen = settings.get('allScreens') && !manualStart && !showBreaksAsRegularWindows && !settings.get('compactBreaks') && contentDisplayId !== -1
  const emitOnId = useContentScreen ? contentDisplayId : 0

  for (let localDisplayId = 0; localDisplayId < displayManager.getDisplayCount(); localDisplayId++) {
    const isBlank = useContentScreen && localDisplayId !== contentDisplayId
    const windowOptions = {
      width: Math.floor(displayManager.getDisplayWidth(localDisplayId) * settings.get('breakWindowWidth')),
      height: Math.floor(displayManager.getDisplayHeight(localDisplayId) * settings.get('breakWindowHeight')),
      autoHideMenuBar: true,
      icon: windowIconPath(),
      resizable: false,
      frame: showBreaksAsRegularWindows,
      show: false,
      transparent: !showBreaksAsRegularWindows,
      ...getBlurredBackgroundWindowOptions(),
      backgroundColor: calculateBackgroundColor(settings.get('miniBreakColor')),
      skipTaskbar: !showBreaksAsRegularWindows,
      focusable: showBreaksAsRegularWindows && !settings.get('breakClickThrough'),
      alwaysOnTop: !showBreaksAsRegularWindows,
      hasShadow: false,
      title: 'Stretchly',
      titleBarStyle: process.platform === 'darwin' ? (showBreaksAsRegularWindows ? 'default' : 'hidden') : undefined,
      titleBarOverlay: process.platform === 'darwin' ? !showBreaksAsRegularWindows : undefined,
      webPreferences: {
        preload: join(__dirname, './microbreak-preload.mjs'),
        backgroundThrottling: false,
        sandbox: false
      }
    }

    if (settings.get('compactBreaks')) {
      Object.assign(windowOptions, getCompactBreakBounds(displayManager.getTargetDisplay(localDisplayId)))
    } else if (fullscreen && process.platform !== 'darwin') {
      windowOptions.width = displayManager.getDisplayWidth(localDisplayId)
      windowOptions.height = displayManager.getDisplayHeight(localDisplayId)
      windowOptions.x = displayManager.getDisplayX(localDisplayId, 0, true)
      windowOptions.y = displayManager.getDisplayY(localDisplayId, 0, true)
    } else if (!(fullscreen && process.platform === 'win32')) {
      windowOptions.x = displayManager.getDisplayX(localDisplayId, windowOptions.width, false)
      windowOptions.y = displayManager.getDisplayY(localDisplayId, windowOptions.height, false)
    }

    let microbreakWinLocal = new BrowserWindow(windowOptions)
    configureBreakWindowPresentation(microbreakWinLocal, settings, displayManager.getTargetDisplay(localDisplayId))
    // seems to help with multiple-displays problems
    if (!settings.get('compactBreaks')) microbreakWinLocal.setSize(windowOptions.width, windowOptions.height)

    microbreakWinLocal.once('ready-to-show', () => {
      log.info('Stretchly: ready-to-show fired')
    })

    const onMiniBreakLoaded = whenBreakWindowReady(microbreakWinLocal, () => {
      ipcMain.off('mini-break-loaded', onMiniBreakLoaded)
      log.info('Stretchly: Mini break window loaded')
      if (showBreaksAsRegularWindows && !settings.get('breakClickThrough')) {
        microbreakWinLocal.show()
      } else {
        microbreakWinLocal.showInactive()
      }

      log.info(`Stretchly: showing window ${localDisplayId + 1} of ${displayManager.getDisplayCount()}`)
      if (process.platform === 'darwin') {
        if (showBreaksAsRegularWindows) {
          microbreakWinLocal.setFullScreen(fullscreen)
        } else {
          microbreakWinLocal.setMinimizable(false)
          microbreakWinLocal.setClosable(false)
          microbreakWinLocal.setKiosk(fullscreen)
        }
      }
      if (localDisplayId === emitOnId && manualStart) {
        if (immediate) breakStartController.start()
        else breakStartController.arm()
      }
      if (localDisplayId === emitOnId && !manualStart) {
        statistics.start('mini', breakDuration)
        breakPlanner.emit('microbreakStarted', true)
        log.info('Stretchly: starting Mini break')
      }
      if (!fullscreen && !settings.get('compactBreaks') && process.platform !== 'darwin') {
        setTimeout(() => {
          microbreakWinLocal.center()
        }, 0)
      }
      updateTray()
    })
    ipcMain.on('mini-break-loaded', onMiniBreakLoaded)

    microbreakWinLocal.loadURL(isBlank ? modalPath + '?blank=1' : modalPath)
    // kiosk fullscreen owns its own Space; CanJoinAllSpaces would eject it (menu bar returns)
    if (!(process.platform === 'darwin' && !showBreaksAsRegularWindows && fullscreen)) {
      microbreakWinLocal.setVisibleOnAllWorkspaces(true)
    }
    microbreakWinLocal.setAlwaysOnTop(!showBreaksAsRegularWindows, 'pop-up-menu')
    if (microbreakWinLocal) {
      microbreakWinLocal.on('close', (e) => {
        if (!isQuitting && breakPlanner.scheduler.timeLeft > 0 && settings.get('microbreakStrictMode')) {
          log.info('Stretchly: preventing closing break window as in strict mode')
          e.preventDefault()
        }
      })
      microbreakWinLocal.once('closed', () => {
        ipcMain.off('mini-break-loaded', onMiniBreakLoaded)
        microbreakWinLocal = null
      })
    }
    microbreakWins.push(microbreakWinLocal)

    if (!settings.get('allScreens')) {
      if (displayManager.getDisplayCount() > 1) {
        log.info('Stretchly: not showing on more Monitors as it is disabled.')
      }
      break
    }
  }
  if (process.platform === 'darwin') {
    if (app.dock.isVisible) {
      app.dock.hide()
    }
  }
}

function updateBreakDebtForecast () {
  if (!statistics || breakPlanner.idlePeriod?.held || !breakPlanner.scheduler?.reference) return 0
  statistics.advance()
  return Math.round(statistics.debt.shares(breakPlanner.largerBreaks(3).map(entry => entry.duration))[0] || 0)
}

function startBreak (type = 'long', immediate = false) {
  const isExtended = type === 'extended'
  const breakLabel = isExtended ? 'Extended' : 'Long'
  const activeBreakWins = isExtended ? extendedBreakWins : breakWins
  if (activeBreakWins) {
    log.warn(`Stretchly: ${breakLabel} break already running, not starting ${breakLabel} break`)
    return
  }

  if (microbreakWins || breakWins || extendedBreakWins) return
  closeBreakNotice()
  const settingPrefix = isExtended ? 'extendedBreak' : 'break'
  const baseDuration = settings.get(`${settingPrefix}Duration`)
  const extra = updateBreakDebtForecast()
  const breakDuration = baseDuration + extra
  const strictMode = settings.get(`${settingPrefix}StrictMode`)
  const postponableDurationPercent = settings.get(`${settingPrefix}PostponableDurationPercent`)
  const postponeEnabled = settings.get(`${settingPrefix}Postpone`)
  const postponable = postponeEnabled && breakPlanner.canPostponeLargerBreak
  const showBreaksAsRegularWindows = settings.get('showBreaksAsRegularWindows') && !settings.get('compactBreaks')
  const fullscreen = settings.get('fullscreen') && !settings.get('compactBreaks')

  statistics.offer({ type, baseDuration })
  statistics.episode.debtPayment = extra

  const modalPath = 'file://' + join(__dirname, '/break.html')
  if (isExtended) {
    extendedBreakWins = []
  } else {
    breakWins = []
  }
  const breakWindows = isExtended ? extendedBreakWins : breakWins
  const bridgeType = isExtended ? 'extended' : 'long'
  const startSession = breakStartController.wait(bridgeType, breakWindows, () => {
    log.info(`Stretchly: starting ${breakLabel} break`)
    statistics.start(type, breakDuration)
    breakPlanner.emit(isExtended ? 'extendedBreakStarted' : 'breakStarted', true, breakDuration)
    updateTray()
  }, 20000)
  breakPlanner.waitForBreakStart(bridgeType)

  const defaultNextIdea = settings.get('ideas') ? breakIdeas.randomElement : ['', '']
  const idea = nextIdea ? (nextIdea.map((val, index) => val || defaultNextIdea[index])) : defaultNextIdea
  nextIdea = null

  if (!settings.get('silentNotifications')) {
    const sound = settings.get('longBreakStartSound')
    if (sound !== 'silence') {
      processWin.webContents.send('play-sound', sound, settings.get('volume'))
    }
  }

  ipcMain.handle(`send-${bridgeType}-break-data`, (event) => {
    const startTime = startSession.started
    const shortcut = settings.get('endBreakShortcut')
    if (shortcut && endBreakShortcutSupported) {
      breakActionShortcut.configure(shortcut, () => {
        if (startSession.started === null) {
          if (postponable) {
            if (isExtended) postponeExtendedBreak()
            else postponeBreak()
          }
          return
        }
        log.info(`Stretchly: end break shortcut pressed during ${breakLabel} break`)
        const countdownStart = startSession.started
        const passedPercent = countdownStart === null ? 0 : (Date.now() - countdownStart) / breakDuration * 100
        if (passedPercent >= 100) {
          decreaseDanger(2)
          if (isExtended) {
            finishExtendedBreak(false)
          } else {
            finishBreak(false)
          }
          return
        }
        if (canPostpone(postponable, passedPercent, postponableDurationPercent)) {
          if (isExtended) {
            postponeExtendedBreak()
          } else {
            postponeBreak()
          }
        } else if (canSkip(strictMode, postponeEnabled, passedPercent, postponableDurationPercent)) {
          increaseDanger(2)
          if (isExtended) {
            finishExtendedBreak(false)
          } else {
            finishBreak(false)
          }
        }
      })
    }
    return [idea, startTime, breakDuration, strictMode,
      postponable, postponableDurationPercent,
      calculateBackgroundColor(settings.get('mainColor')), danger, settings.get('breakHealthMode'), startSession.deadline, postponeEnabled]
  })

  const emitOnId = 0

  for (let localDisplayId = 0; localDisplayId < displayManager.getDisplayCount(); localDisplayId++) {
    const windowOptions = {
      width: Math.floor(displayManager.getDisplayWidth(localDisplayId) * settings.get('breakWindowWidth')),
      height: Math.floor(displayManager.getDisplayHeight(localDisplayId) * settings.get('breakWindowHeight')),
      autoHideMenuBar: true,
      icon: windowIconPath(),
      resizable: false,
      frame: showBreaksAsRegularWindows,
      show: false,
      transparent: !showBreaksAsRegularWindows,
      ...getBlurredBackgroundWindowOptions(),
      backgroundColor: calculateBackgroundColor(settings.get('mainColor')),
      skipTaskbar: !showBreaksAsRegularWindows,
      focusable: showBreaksAsRegularWindows && !settings.get('breakClickThrough'),
      alwaysOnTop: !showBreaksAsRegularWindows,
      hasShadow: false,
      title: 'Stretchly',
      titleBarStyle: process.platform === 'darwin' ? (showBreaksAsRegularWindows ? 'default' : 'hidden') : undefined,
      titleBarOverlay: process.platform === 'darwin' ? !showBreaksAsRegularWindows : undefined,
      webPreferences: {
        preload: join(__dirname, isExtended ? './extended-break-preload.mjs' : './break-preload.mjs'),
        backgroundThrottling: false,
        sandbox: false
      }
    }

    if (settings.get('compactBreaks')) {
      Object.assign(windowOptions, getCompactBreakBounds(displayManager.getTargetDisplay(localDisplayId)))
    } else if (fullscreen && process.platform !== 'darwin') {
      windowOptions.width = displayManager.getDisplayWidth(localDisplayId)
      windowOptions.height = displayManager.getDisplayHeight(localDisplayId)
      windowOptions.x = displayManager.getDisplayX(localDisplayId, 0, true)
      windowOptions.y = displayManager.getDisplayY(localDisplayId, 0, true)
    } else if (!(fullscreen && process.platform === 'win32')) {
      windowOptions.x = displayManager.getDisplayX(localDisplayId, windowOptions.width, false)
      windowOptions.y = displayManager.getDisplayY(localDisplayId, windowOptions.height, false)
    }

    let breakWinLocal = new BrowserWindow(windowOptions)
    configureBreakWindowPresentation(breakWinLocal, settings, displayManager.getTargetDisplay(localDisplayId))
    // seems to help with multiple-displays problems
    if (!settings.get('compactBreaks')) breakWinLocal.setSize(windowOptions.width, windowOptions.height)

    breakWinLocal.once('ready-to-show', () => {
      log.info('Stretchly: ready-to-show fired')
    })

    const onLongBreakLoaded = whenBreakWindowReady(breakWinLocal, () => {
      ipcMain.off(`${bridgeType}-break-loaded`, onLongBreakLoaded)
      log.info(`Stretchly: ${breakLabel} break window loaded`)
      if (showBreaksAsRegularWindows && !settings.get('breakClickThrough')) {
        breakWinLocal.show()
      } else {
        breakWinLocal.showInactive()
      }

      log.info(`Stretchly: showing window ${localDisplayId + 1} of ${displayManager.getDisplayCount()}`)
      if (process.platform === 'darwin') {
        if (showBreaksAsRegularWindows) {
          breakWinLocal.setFullScreen(fullscreen)
        } else {
          breakWinLocal.setMinimizable(false)
          breakWinLocal.setClosable(false)
          breakWinLocal.setKiosk(fullscreen)
        }
      }
      if (localDisplayId === emitOnId) {
        if (immediate) breakStartController.start()
        else breakStartController.arm()
      }

      if (!fullscreen && !settings.get('compactBreaks') && process.platform !== 'darwin') {
        setTimeout(() => {
          breakWinLocal.center()
        }, 0)
      }
      updateTray()
    })
    ipcMain.on(`${bridgeType}-break-loaded`, onLongBreakLoaded)

    breakWinLocal.loadURL(modalPath)
    // kiosk fullscreen owns its own Space; CanJoinAllSpaces would eject it (menu bar returns)
    if (!(process.platform === 'darwin' && !showBreaksAsRegularWindows && fullscreen)) {
      breakWinLocal.setVisibleOnAllWorkspaces(true)
    }
    breakWinLocal.setAlwaysOnTop(!showBreaksAsRegularWindows, 'pop-up-menu')
    if (breakWinLocal) {
      breakWinLocal.on('close', (e) => {
        if (!isQuitting && breakPlanner.scheduler.timeLeft > 0 && settings.get(`${settingPrefix}StrictMode`)) {
          log.info('Stretchly: preventing closing break window as in strict mode')
          e.preventDefault()
        }
      })
      breakWinLocal.once('closed', () => {
        ipcMain.off(`${bridgeType}-break-loaded`, onLongBreakLoaded)
        breakWinLocal = null
      })
    }
    breakWindows.push(breakWinLocal)

    if (!settings.get('allScreens')) {
      if (displayManager.getDisplayCount() > 1) {
        log.info('Stretchly: not showing on more Monitors as it is disabled.')
      }
      break
    }
  }
  if (process.platform === 'darwin') {
    if (app.dock.isVisible) {
      app.dock.hide()
    }
  }
}

function breakComplete (shouldPlaySound, windows, breakType) {
  breakStartController.close(windows)
  breakActionShortcut.clear()
  if (shouldPlaySound && !settings.get('silentNotifications')) {
    const audio = breakType === 'mini' ? 'miniBreakAudio' : 'longBreakAudio'
    processWin.webContents.send('play-sound', settings.get(audio), settings.get('volume'))
  }
  if (process.platform === 'darwin') {
    // get focus on the last app
    Menu.sendActionToFirstResponder('hide:')
  }
  return closeWindows(windows)
}

function increaseDanger (amount) {
  if (!settings.get('breakHealthMode')) {
    return
  }
  danger = Math.min(danger + amount, 10)
  log.info(`Stretchly: danger increased to ${danger}`)
}

function decreaseDanger (amount) {
  if (!settings.get('breakHealthMode')) {
    return
  }
  danger = Math.max(danger - amount, 0)
  log.info(`Stretchly: danger decreased to ${danger}`)
}

function enterManualAwaitPhase (type, shouldPlaySound) {
  const isMini = type === 'mini'
  const isExtended = type === 'extended'
  const manualSettingKey = isMini ? 'miniBreakManualFinish' : isExtended ? 'extendedBreakManualFinish' : 'longBreakManualFinish'
  if (!settings.get(manualSettingKey)) return
  if (shouldPlaySound && !settings.get('silentNotifications')) {
    const audioKey = isMini ? 'miniBreakAudio' : 'longBreakAudio'
    processWin.webContents.send('play-sound', settings.get(audioKey), settings.get('volume'))
  }
  const wins = isMini ? microbreakWins : isExtended ? extendedBreakWins : breakWins
  if (wins) {
    wins.forEach(w => {
      if (w && !w.isDestroyed()) {
        w.webContents.send('enter-manual-await', isMini ? 'microbreak' : 'break')
      }
    })
  }
  log.info('Stretchly: entering manual finish phase (' + (isMini ? 'Mini' : isExtended ? 'Extended' : 'Long') + ' break)')
}

const enterMiniBreakManualContinuation = (shouldPlaySound) => enterManualAwaitPhase('mini', shouldPlaySound)
const enterLongBreakManualContinuation = (shouldPlaySound) => enterManualAwaitPhase('long', shouldPlaySound)
const enterExtendedBreakManualContinuation = (shouldPlaySound) => enterManualAwaitPhase('extended', shouldPlaySound)

function finishMicrobreak (shouldPlaySound = true, shouldPlanNext = true, options = {}) {
  if (!microbreakWins) return
  const episode = statistics?.episode
  if (options.skipped) statistics?.skip()
  else if (shouldPlanNext) statistics?.finish(Boolean(episode?.hasStarted && Date.now() - episode.activeStartedAt >= episode.duration))
  else statistics?.cancel()
  microbreakWins = breakComplete(shouldPlaySound, microbreakWins, 'mini')
  log.info(`Stretchly: finishing Mini break (shouldPlanNext: ${shouldPlanNext})`)
  if (shouldPlanNext) {
    breakPlanner.nextBreak()
  } else {
    breakPlanner.clear()
  }
  updateTray()
}

function finishBreak (shouldPlaySound = true, shouldPlanNext = true, options = {}) {
  if (!breakWins) return
  if (options.skipped || (shouldPlanNext && statistics?.episode && (!statistics.episode.hasStarted || Date.now() - statistics.episode.activeStartedAt < statistics.episode.duration))) {
    statistics?.skip()
  } else {
    statistics?.advance()
    const episode = statistics?.episode
    if (shouldPlanNext) statistics?.finish(Boolean(episode?.hasStarted && Date.now() - episode.activeStartedAt >= episode.duration))
    else statistics?.cancel()
  }
  breakWins = breakComplete(shouldPlaySound, breakWins, 'long')
  log.info(`Stretchly: finishing Long break (shouldPlanNext: ${shouldPlanNext})`)
  if (shouldPlanNext) {
    breakPlanner.nextBreak()
  } else {
    breakPlanner.clear()
  }
  updateTray()
}

function finishExtendedBreak (shouldPlaySound = true, shouldPlanNext = true, options = {}) {
  if (!extendedBreakWins) return
  if (options.skipped || (shouldPlanNext && statistics?.episode && (!statistics.episode.hasStarted || Date.now() - statistics.episode.activeStartedAt < statistics.episode.duration))) {
    statistics?.skip()
  } else {
    statistics?.advance()
    const episode = statistics?.episode
    if (shouldPlanNext) statistics?.finish(Boolean(episode?.hasStarted && Date.now() - episode.activeStartedAt >= episode.duration))
    else statistics?.cancel()
  }
  extendedBreakWins = breakComplete(shouldPlaySound, extendedBreakWins, 'long')
  log.info(`Stretchly: finishing Extended break (shouldPlanNext: ${shouldPlanNext})`)
  if (shouldPlanNext) {
    breakPlanner.nextBreak()
  } else {
    breakPlanner.clear()
  }
  updateTray()
}

function postponeMicrobreak () {
  if (!microbreakWins || breakPlanner.scheduler?.reference !== 'finishMicrobreak') return
  statistics?.postpone()
  increaseDanger(1)
  microbreakWins = breakComplete(false, microbreakWins, 'mini')
  breakPlanner.postponeCurrentBreak()
  log.info('Stretchly: postponing Mini break')
  updateTray()
}

function postponeBreak () {
  if (!breakWins || breakPlanner.scheduler?.reference !== 'finishBreak' ||
    !settings.get('breakPostpone') || !breakPlanner.canPostponeLargerBreak) return
  statistics?.postpone()
  increaseDanger(1)
  breakWins = breakComplete(false, breakWins, 'long')
  breakPlanner.postponeCurrentBreak()
  log.info('Stretchly: postponing Long break')
  updateTray()
}

function postponeExtendedBreak () {
  if (!extendedBreakWins || breakPlanner.scheduler?.reference !== 'finishExtendedBreak' ||
    !settings.get('extendedBreakPostpone') || !breakPlanner.canPostponeLargerBreak) return
  statistics?.postpone()
  increaseDanger(1)
  extendedBreakWins = breakComplete(false, extendedBreakWins, 'long')
  breakPlanner.postponeCurrentBreak()
  log.info('Stretchly: postponing Extended break')
  updateTray()
}

function recordScheduleJump (target) {
  if (!statistics) return
  statistics.advance()
  if (statistics.episode && statistics.episode.type !== 'mini') statistics.skip()
  else {
    const next = breakPlanner.largerBreaks(1)[0]
    const skipping = target === 'microbreak'
      ? breakPlanner._scheduledBreakType !== 'microbreak'
      : next?.type !== target
    if (next && skipping) statistics.skipLarger(next.type === 'extendedBreak' ? 'extended' : 'long', next.duration)
    statistics.abandon()
  }
  statistics.debt.replan()
}

function skipToMicrobreak (delay) {
  closeBreakNotice()
  recordScheduleJump('microbreak')
  if (microbreakWins) {
    increaseDanger(1)
    microbreakWins = breakComplete(false, microbreakWins)
  }
  if (breakWins) {
    increaseDanger(2)
    breakWins = breakComplete(false, breakWins)
  }
  if (extendedBreakWins) {
    increaseDanger(2)
    extendedBreakWins = breakComplete(false, extendedBreakWins)
  }
  if (delay) {
    breakPlanner.skipToMicrobreak(delay)
    log.info(`Stretchly: skipping to Mini break in ${delay}ms`)
  } else {
    breakPlanner.skipToMicrobreak()
    log.info('Stretchly: skipping to Mini break')
  }
  updateTray()
}

function skipToBreak (delay) {
  closeBreakNotice()
  recordScheduleJump('break')
  if (microbreakWins) {
    increaseDanger(1)
    microbreakWins = breakComplete(false, microbreakWins)
  }
  if (breakWins) {
    increaseDanger(2)
    breakWins = breakComplete(false, breakWins)
  }
  if (extendedBreakWins) {
    increaseDanger(2)
    extendedBreakWins = breakComplete(false, extendedBreakWins)
  }
  if (delay) {
    breakPlanner.skipToBreak(delay)
    log.info(`Stretchly: skipping to Long break in ${delay}ms`)
  } else {
    breakPlanner.skipToBreak()
    log.info('Stretchly: skipping to Long break')
  }
  updateTray()
}

function skipToExtendedBreak (delay) {
  closeBreakNotice()
  recordScheduleJump('extendedBreak')
  if (microbreakWins) {
    increaseDanger(1)
    microbreakWins = breakComplete(false, microbreakWins)
  }
  if (breakWins) {
    increaseDanger(2)
    breakWins = breakComplete(false, breakWins)
  }
  if (extendedBreakWins) {
    increaseDanger(2)
    extendedBreakWins = breakComplete(false, extendedBreakWins)
  }
  if (delay) {
    breakPlanner.skipToExtendedBreak(delay)
    log.info(`Stretchly: skipping to Extended break in ${delay}ms`)
  } else {
    breakPlanner.skipToExtendedBreak()
    log.info('Stretchly: skipping to Extended break')
  }
  updateTray()
}

function resetBreaks () {
  closeBreakNotice()
  statistics?.resetDebt()
  statistics?.abandon()
  if (microbreakWins) {
    microbreakWins = breakComplete(false, microbreakWins)
  }
  if (breakWins) {
    breakWins = breakComplete(false, breakWins)
  }
  if (extendedBreakWins) {
    extendedBreakWins = breakComplete(false, extendedBreakWins)
  }
  danger = 0
  log.info(`Stretchly: danger reset to ${danger}`)
  breakPlanner.reset()
  log.info('Stretchly: resetting breaks')
  updateTray()
}

function resetTimeDebt () {
  if (!statistics) return
  statistics.clearTimeDebt()
  updateBreakDebtForecast()
  statisticsFile?.schedule(() => statistics.serialize())
  statisticsFile?.flush()
  log.info('Stretchly: resetting time debt')
  updateTray()
}

function calculateBackgroundColor (color) {
  let opacityMultiplier = 1
  if (settings.get('transparentMode')) {
    opacityMultiplier = settings.get('opacity')
  }
  return color + Math.round(opacityMultiplier * 255).toString(16).padStart(2, '0')
}

function loadIdeas () {
  let longBreakIdeasData
  let miniBreakIdeasData
  if (settings.get('useIdeasFromSettings')) {
    longBreakIdeasData = settings.get('breakIdeas')
    miniBreakIdeasData = settings.get('microbreakIdeas')
    log.info('Stretchly: loading custom break ideas from preferences file')
  } else {
    const t = i18next.getFixedT('en')
    miniBreakIdeasData = Object.keys(t('miniBreakIdeas',
      { returnObjects: true }))
      .map((item) => {
        return { data: i18next.t(`miniBreakIdeas.${item}.text`), enabled: true }
      })

    longBreakIdeasData = Object.keys(t('longBreakIdeas',
      { returnObjects: true }))
      .map((item) => {
        return { data: [i18next.t(`longBreakIdeas.${item}.title`), i18next.t(`longBreakIdeas.${item}.text`)], enabled: true }
      })
    log.info('Stretchly: loading default break ideas')
  }

  breakIdeas = new IdeasLoader(longBreakIdeasData).ideas()
  microbreakIdeas = new IdeasLoader(miniBreakIdeasData).ideas()
}

function pauseBreaks (milliseconds) {
  closeBreakNotice()
  statistics?.pause()
  if (microbreakWins) {
    increaseDanger(1)
    finishMicrobreak(false)
  }
  if (breakWins) {
    increaseDanger(2)
    finishBreak(false)
  }
  if (extendedBreakWins) {
    increaseDanger(2)
    finishExtendedBreak(false)
  }
  breakPlanner.pause(milliseconds)
  log.info(`Stretchly: pausing breaks for ${milliseconds}ms`)
  updateTray()
}

function resumeBreaks (notify = true) {
  if (breakPlanner.dndManager.isOnDnd) {
    log.info('Stretchly: not resuming breaks because in Do Not Disturb')
  } else {
    breakPlanner.resume()
    statistics?.resume()
    log.info('Stretchly: resuming breaks')
    if (notify) {
      showNotification(i18next.t('main.resumingBreaks'))
    }
  }
  updateTray()
}

function createPreferencesWindow () {
  if (preferencesWin) {
    preferencesWin.show()
    return
  }
  const modalPath = 'file://' + join(__dirname, '/preferences.html')
  const workArea = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workAreaSize
  const width = Math.min(1020, Math.floor(workArea.width * 0.9))
  const height = Math.min(740, Math.floor(workArea.height * 0.9))
  preferencesWin = new BrowserWindow({
    autoHideMenuBar: true,
    show: false,
    icon: windowIconPath(),
    width,
    height,
    minWidth: Math.min(560, width),
    minHeight: Math.min(400, height),
    x: displayManager.getDisplayX(-1, width),
    y: displayManager.getDisplayY(-1, height),
    backgroundColor: '#EDEDED',
    webPreferences: {
      preload: join(__dirname, './preferences-preload.mjs'),
      sandbox: false
    }
  })
  preferencesWin.webContents.loadURL(modalPath)
  preferencesWin.once('ready-to-show', () => {
    preferencesWin.center()
    preferencesWin.show()
  })
  preferencesWin.once('closed', () => {
    preferencesWin = null
  })
}

function updateTray () {
  if (process.platform === 'darwin') {
    if (app.dock.isVisible) {
      app.dock.hide()
    }
  }

  if (!appIcon && !settings.get('showTrayIcon')) {
    return
  }

  if (settings.get('showTrayIcon')) {
    if (!appIcon) {
      appIcon = new Tray(trayIconPath())
      appIcon.on('double-click', () => {
        createPreferencesWindow()
      })
      appIcon.on('click', () => {
        appIcon.popUpContextMenu(Menu.buildFromTemplate(currentTrayMenuTemplate))
      })
    }
    if (!trayUpdateIntervalObj) {
      trayUpdateIntervalObj = setInterval(updateTray, 10000)
    }

    updateToolTip()

    const newTrayIconPath = trayIconPath()
    if (newTrayIconPath !== currentTrayIconPath) {
      appIcon.setImage(newTrayIconPath)
      currentTrayIconPath = newTrayIconPath
    }

    const newTrayMenuTemplate = getTrayMenuTemplate()
    if (JSON.stringify(newTrayMenuTemplate) !== JSON.stringify(currentTrayMenuTemplate)) {
      const trayMenu = Menu.buildFromTemplate(newTrayMenuTemplate)
      appIcon.setContextMenu(trayMenu)
      currentTrayMenuTemplate = newTrayMenuTemplate
    }
  }
}

function skipCurrentBreak () {
  if (microbreakWins) {
    increaseDanger(1)
    finishMicrobreak(false, true, { skipped: true })
  } else if (breakWins) {
    increaseDanger(2)
    finishBreak(false, true, { skipped: true })
  } else if (extendedBreakWins) {
    increaseDanger(2)
    finishExtendedBreak(false, true, { skipped: true })
  }
}

function getTrayMenuTemplate () {
  const trayMenu = []

  if (!settings.get('disableAppUpdateFeatures') && global.isNewVersion) {
    trayMenu.push({
      label: i18next.t('main.downloadLatestVersion'),
      click: function () {
        shell.openExternal('https://hovancik.net/stretchly/downloads')
      }
    }, {
      type: 'separator'
    })
  }

  const statusMessage = new StatusMessages({
    breakPlanner,
    settings,
    i18next,
    humanizeDuration
  }).trayMessage

  if (statusMessage !== '') {
    const messages = statusMessage.split('\n')
    for (const index in messages) {
      trayMenu.push({
        label: messages[index],
        enabled: false
      })
    }

    trayMenu.push({
      type: 'separator'
    })
  }

  if (['finishMicrobreak', 'finishBreak', 'finishExtendedBreak'].includes(breakPlanner.scheduler.reference)) {
    trayMenu.push({ label: i18next.t('main.skipCurrentBreak'), click: skipCurrentBreak })
  }

  if (!(breakPlanner.isPaused || breakPlanner.dndManager.isOnDnd || breakPlanner.appExclusionsManager.isSchedulerCleared)) {
    let submenu = []
    if (settings.get('microbreak')) {
      submenu = submenu.concat([{
        label: i18next.t('main.toMicrobreak'),
        click: () => skipToMicrobreak()
      }])
    }
    if (settings.get('break')) {
      submenu = submenu.concat([{
        label: i18next.t('main.toBreak'),
        click: () => skipToBreak()
      }])
    }
    if (settings.get('break') && settings.get('extendedBreak')) {
      submenu = submenu.concat([{
        label: i18next.t('main.toExtendedBreak'),
        click: () => skipToExtendedBreak()
      }])
    }
    if (settings.get('break') || settings.get('microbreak') || settings.get('extendedBreak')) {
      trayMenu.push({
        label: i18next.t('main.skipToTheNext'),
        submenu
      })
    }
  }

  if (breakPlanner.isPaused) {
    trayMenu.push({
      label: i18next.t('main.resume'),
      click: function () {
        resumeBreaks(false)
        updateTray()
      }
    })
  } else if (!(breakPlanner.dndManager.isOnDnd || breakPlanner.appExclusionsManager.isSchedulerCleared)) {
    trayMenu.push({
      label: i18next.t('main.pause'),
      submenu: [
        {
          label: i18next.t('utils.minutes', { count: 30 }),
          accelerator: settings.get('pauseBreaksFor30MinutesShortcut') || null,
          click: function () {
            pauseBreaks(1800 * 1000)
          }
        }, {
          label: i18next.t('main.forHour'),
          accelerator: settings.get('pauseBreaksFor1HourShortcut') || null,
          click: function () {
            pauseBreaks(3600 * 1000)
          }
        }, {
          label: i18next.t('main.for2Hours'),
          accelerator: settings.get('pauseBreaksFor2HoursShortcut') || null,
          click: function () {
            pauseBreaks(3600 * 2 * 1000)
          }
        }, {
          label: i18next.t('main.for5Hours'),
          accelerator: settings.get('pauseBreaksFor5HoursShortcut') || null,
          click: function () {
            pauseBreaks(3600 * 5 * 1000)
          }
        }, {
          label: i18next.t('main.untilMorning'),
          accelerator: settings.get('pauseBreaksUntilMorningShortcut') || null,
          click: function () {
            const untilMorning = new UntilMorning(settings).msToSunrise()
            pauseBreaks(untilMorning)
          }
        }, {
          type: 'separator'
        }, {
          label: i18next.t('main.indefinitely'),
          click: function () {
            pauseBreaks(1)
          }
        }
      ]
    }, {
      label: i18next.t('main.resetBreaks'),
      click: resetBreaks
    })
  }

  trayMenu.push({
    label: i18next.t('main.resetTimeDebt'),
    click: resetTimeDebt
  }, {
    type: 'separator'
  }, {
    label: i18next.t('main.preferences'),
    click: function () {
      createPreferencesWindow()
    }
  })

  if (global.isContributor) {
    trayMenu.push({
      label: i18next.t('main.contributorPreferences'),
      click: function () {
        createContributorSettingsWindow()
      }
    }, {
      label: i18next.t('main.syncPreferences'),
      click: function () {
        createSyncPreferencesWindow()
      }
    })
  }

  trayMenu.push({
    type: 'separator'
  }, {
    label: i18next.t('main.quitStretchly'),
    role: 'quit',
    click: function () {
      app.quit()
    }
  })

  return trayMenu
}

function updateToolTip () {
  let trayMessage = i18next.t('main.toolTipHeader')
  const message = new StatusMessages({
    breakPlanner,
    settings,
    i18next,
    humanizeDuration
  }).trayMessage
  if (message !== '') {
    trayMessage += '\n\n' + message
  }
  if (appIcon) {
    appIcon.setToolTip(trayMessage)
  }
}

function showNotification (text) {
  processWin.webContents.send('show-notification',
    text,
    settings.get('silentNotifications')
  )
}

ipcMain.on('postpone-mini-break', function (event) {
  log.info('Stretchly: postpone button clicked during Mini break')
  postponeMicrobreak()
})

ipcMain.on('postpone-long-break', function (event) {
  log.info('Stretchly: postpone button clicked during Long break')
  postponeBreak()
})

ipcMain.on('postpone-extended-break', function (event) {
  log.info('Stretchly: postpone button clicked during Extended break')
  postponeExtendedBreak()
})

ipcMain.on('finish-mini-break', function (event, shouldPlaySound, manualAwaiting) {
  log.info(`Stretchly: finish button clicked during Mini break (manualAwaiting: ${manualAwaiting})`)
  if (manualAwaiting) {
    decreaseDanger(1)
  } else {
    increaseDanger(1)
  }
  finishMicrobreak(shouldPlaySound)
})

ipcMain.on('finish-long-break', function (event, shouldPlaySound, manualAwaiting) {
  log.info(`Stretchly: finish button clicked during Long break (manualAwaiting: ${manualAwaiting})`)
  if (manualAwaiting) {
    decreaseDanger(2)
  } else {
    increaseDanger(2)
  }
  finishBreak(shouldPlaySound)
})

ipcMain.on('finish-extended-break', function (event, shouldPlaySound, manualAwaiting) {
  log.info(`Stretchly: finish button clicked during Extended break (manualAwaiting: ${manualAwaiting})`)
  if (manualAwaiting) {
    decreaseDanger(2)
  } else {
    increaseDanger(2)
  }
  finishExtendedBreak(shouldPlaySound)
})

ipcMain.handle('break-statistics-data', event => {
  const windows = [microbreakWins, breakWins, extendedBreakWins].filter(Boolean).flat()
  if (!windows.some(window => !window.isDestroyed() && window.webContents === event.sender)) return null
  const second = Math.floor(Date.now() / 1000)
  if (!statisticsCache || statisticsCache.second !== second) {
    statisticsCache = { second, snapshot: statistics.snapshot() }
  }
  return statisticsCache.snapshot
})

ipcMain.handle('start-visible-break', (event, type) => breakStartController.start(type, event.sender))

function sameShortcut (first, second) {
  const normalize = value => value.toLowerCase()
    .replace(/cmdorctrl|commandorcontrol/g, process.platform === 'darwin' ? 'cmd' : 'ctrl')
    .replace(/command/g, 'cmd')
    .replace(/control/g, 'ctrl')
    .split('+').map(key => key.trim()).sort().join('+')
  return Boolean(first && second && normalize(first) === normalize(second))
}

ipcMain.handle('save-break-shortcut', (event, value) => {
  if (typeof value !== 'string' || sameShortcut(value, settings.get('startLargerBreakShortcut')) || !breakActionShortcut.configure(value)) return false
  settings.set('endBreakShortcut', value.trim())
  return true
})

ipcMain.handle('save-larger-break-shortcut', (event, value) => {
  if (typeof value !== 'string' || sameShortcut(value, settings.get('endBreakShortcut')) ||
      !largerBreakShortcut.configure(value, startNextBreak)) return false
  settings.set('startLargerBreakShortcut', value.trim())
  return true
})

ipcMain.on('save-setting', function (event, key, value) {
  if (key === 'bubbleSweepDuration') {
    if (Number.isInteger(value) && value >= 0 && value <= 3000) settings.set(key, value)
    return
  }
  if (key === 'largerBreakPostponeLimit') {
    if (Number.isInteger(value) && value >= 0 && value <= 99) settings.set(key, value)
    return
  }

  if (['breakDuration', 'extendedBreakDuration', 'break', 'extendedBreak', 'extendedBreakInterval', 'microbreakInterval', 'breakInterval'].includes(key)) {
    statistics?.advance()
    statistics?.debt.replan()
  }
  if (key === 'manualBreakStart') {
    if (typeof value !== 'boolean') return
    settings.set(key, value)
    return
  }

  if (key === 'miniBreakAutoStartDelay') {
    if (!Number.isFinite(value) || value < 0 || value > 120000) return
    settings.set(key, value)
    if (value > 0) settings.set('microbreakPostponeTime', value)
    return
  }

  if (key === 'breakDisplayMode') {
    setBreakDisplayMode(settings, value)
    return
  }

  if (key === 'breakClickThrough') {
    if (typeof value !== 'boolean') return
    settings.set(key, value)
    updateBreakClickThrough([microbreakWins, breakWins, extendedBreakWins], value)
    return
  }

  if (['microbreakPostponeTime', 'breakPostponeTime', 'extendedBreakPostponeTime'].includes(key) &&
      (!Number.isFinite(value) || value < 60000 || value > 1800000)) return

  if (key === 'naturalBreaks') {
    breakPlanner.naturalBreaks(value)
  }

  if (key === 'monitorDnd') {
    breakPlanner.doNotDisturb(value)
  }

  if (key === 'language') {
    i18next.changeLanguage(value)
  }

  if (key === 'themeSource') {
    nativeTheme.themeSource = value
  }

  if (key === 'longBreakAudio') {
    settings.set('miniBreakAudio', value)
  }

  if (key === 'mainColor') {
    settings.set('miniBreakColor', value)
  }

  if (key === 'showTrayIcon') {
    settings.set('showTrayIcon', value)
    if (value) {
      updateTray()
    } else {
      clearInterval(trayUpdateIntervalObj)
      trayUpdateIntervalObj = null
      appIcon.destroy()
      appIcon = null
    }
  }

  if (key === 'openAtLogin') {
    autostartManager.setAutostartEnabled(value)
  }

  if (key === 'breakHealthMode' && !value) {
    danger = 0
    log.info('Stretchly: danger reset after disabling breakHealthMode')
  }

  settings.set(key, value)
  if (['breakDuration', 'extendedBreakDuration', 'break', 'extendedBreak', 'extendedBreakInterval', 'microbreakInterval', 'breakInterval'].includes(key)) updateBreakDebtForecast()

  updateTray()
})

ipcMain.on('update-tray', function (event) {
  updateTray()
})

ipcMain.on('restore-defaults', (event) => {
  const dialogOpts = {
    type: 'question',
    title: i18next.t('main.restoreDefaults'),
    message: i18next.t('main.warning'),
    buttons: [i18next.t('main.continue'), i18next.t('main.cancel')]
  }
  dialog.showMessageBox(dialogOpts).then(async (returnValue) => {
    if (returnValue.response === 0) {
      log.info('Stretchly: restoring default settings')
      settings.store = Object.assign(defaultSettings, { isFirstRun: false, __internal__: settings.get('__internal__') })
      initialize(false)
      event.sender.reload()
    }
  })
})

ipcMain.on('play-sound', (event, sound) => {
  processWin.webContents.send('play-sound', sound, settings.get('volume'))
})

ipcMain.handle('show-debug', (event) => {
  const reference = breakPlanner.scheduler.reference
  const timeleft = formatTimeRemaining(
    breakPlanner.scheduler.timeLeft, settings.get('language'),
    i18next, humanizeDuration
  )
  const breaknumber = breakPlanner.breakNumber
  const postponesnumber = breakPlanner.postponesNumber
  const doNotDisturb = breakPlanner.dndManager.isOnDnd
  let settingsFile = settings.path
  let logsFile = log.transports.file.getFile().path
  let imagesFolder = join(app.getPath('userData'), 'images')
  if (insideWindowsStore()) {
    settingsFile = settingsFile.replace('Roaming', 'Local\\Packages\\33881JanHovancik.stretchly_24fg4m0zq65je\\LocalCache\\Roaming')
    logsFile = logsFile.replace('Roaming', 'Local\\Packages\\33881JanHovancik.stretchly_24fg4m0zq65je\\LocalCache\\Roaming')
    imagesFolder = imagesFolder.replace('Roaming', 'Local\\Packages\\33881JanHovancik.stretchly_24fg4m0zq65je\\LocalCache\\Roaming')
  }
  return [
    reference,
    timeleft,
    breaknumber,
    postponesnumber,
    settingsFile,
    logsFile,
    doNotDisturb,
    imagesFolder
  ]
})

ipcMain.on('open-preferences', function (event) {
  createPreferencesWindow()
})

ipcMain.on('set-contributor', function (event) {
  const dir = app.getPath('userData')
  const contributorStampFile = `${dir}/stamp`
  writeFile(contributorStampFile, DateTime.now().toString(), () => { })
  global.isContributor = true
  log.info('Stretchly: Logged in. Thanks for your contributions!')
  if (preferencesWin) {
    preferencesWin.webContents.send('enable-contributor-preferences')
  }
  updateTray()
})

ipcMain.on('open-contributor-preferences', function () {
  createContributorSettingsWindow()
})

ipcMain.on('open-contributor-auth', function (event, provider) {
  if (myStretchlyWin) {
    myStretchlyWin.show()
    return
  }
  const myStretchlyUrl = `https://my.stretchly.net/app/v1?provider=${provider}`
  myStretchlyWin = new BrowserWindow({
    autoHideMenuBar: true,
    show: false,
    width: 1000,
    height: 700,
    icon: windowIconPath(),
    x: displayManager.getDisplayX(),
    y: displayManager.getDisplayY(),
    backgroundColor: 'whitesmoke',
    webPreferences: {
      preload: join(__dirname, './electron-bridge.mjs'),
      sandbox: false
    }
  })
  myStretchlyWin.webContents.loadURL(myStretchlyUrl)

  myStretchlyWin.once('closed', () => {
    myStretchlyWin = null
  })

  myStretchlyWin.once('ready-to-show', () => {
    myStretchlyWin.center()
    myStretchlyWin.show()
  })
})

ipcMain.on('open-sync-preferences', () => {
  createSyncPreferencesWindow()
})

ipcMain.handle('current-settings', (event) => {
  return settings.store
})

ipcMain.handle('restore-remote-settings', (event, remoteSettings) => {
  log.info('Stretchly: restoring remote settings')
  settings.store = remoteSettings
  initialize(false)
})

ipcMain.handle('i18next-translate', (event, key, options) => {
  return i18next.t(key, options)
})

ipcMain.handle('i18next-dir', (event) => {
  return i18next.dir()
})

ipcMain.handle('settings-get', (event, key) => {
  return settings.get(key)
})

ipcMain.on('close-current-window', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (win) {
    win.close()
  }
})

ipcMain.handle('get-window-bounds', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  return win.getBounds()
})

ipcMain.on('set-window-size', (event, width, height) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  win.setSize(width, height)
})

ipcMain.handle('get-version', (event) => {
  return app.getVersion()
})

ipcMain.handle('resolve-local-image', (event, filename) => {
  const imagesPath = join(app.getPath('userData'), 'images')
  return resolveLocalImage(imagesPath, filename)
})
