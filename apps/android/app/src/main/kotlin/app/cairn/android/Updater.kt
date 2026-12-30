package app.cairn.android

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.app.PendingIntent
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.IntentCompat
import app.cairn.android.api.model.PhoneApp
import app.cairn.android.data.LocalState
import java.io.File
import java.io.IOException
import java.time.Duration
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** This app's version, and the newer one that the server has. [later]: the person put it off. */
data class AppVersion(val name: String = "", val newer: PhoneApp? = null, val later: Boolean = false) {
    companion object {
        private val LATER: Duration = Duration.ofDays(7)

        fun of(context: Context, offered: PhoneApp?, state: LocalState, now: Long): AppVersion {
            val own = context.packageManager.getPackageInfo(context.packageName, 0)
            val newer = offered?.takeIf { it.versionCode > own.longVersionCode }
            val later = newer != null && state.laterVersion == newer.versionCode && now - state.laterAt in 0 until LATER.toMillis()
            return AppVersion(own.versionName.orEmpty(), newer, later)
        }
    }
}

/** How far installing a newer version is. */
sealed interface Updating {
    data object Idle : Updating
    data class Downloading(val percent: Int) : Updating
    data object Installing : Updating

    /** [blocked]: the phone's own security settings may be why. */
    data class Failed(val text: String, val blocked: Boolean = false) : Updating
}

/** Puts a newer version of the app in this one's place. Tests have their own. */
fun interface Installer {
    enum class Result { DONE, DECLINED, FAILED }

    suspend fun install(apk: File): Result
}

/** Gets a newer version of the app from the server and installs it, once the person asks for it. */
class Updater(private val context: Context, private val scope: CoroutineScope, private val api: CairnApi, private val pairing: () -> Pairing) {
    var state: Updating by mutableStateOf(Updating.Idle)
        private set
    private var job: Job? = null

    fun start(app: PhoneApp) {
        if (job?.isActive == true) return
        state = Updating.Downloading(0)
        job = scope.launch {
            val apk = file(context)
            try {
                state = update(app, apk)
            } finally {
                withContext(Dispatchers.IO) { apk.delete() }
            }
        }
    }

    private suspend fun update(app: PhoneApp, apk: File): Updating {
        try {
            withContext(Dispatchers.IO) { apk.parentFile?.mkdirs() }
            api.phoneApp(pairing(), apk, app.propertySize) { percent ->
                job?.ensureActive()
                if (state != Updating.Downloading(percent)) state = Updating.Downloading(percent)
            }
        } catch (e: ApiException) {
            Log.w(TAG, "download: ${e.status} ${e.message}")
            return Updating.Failed("Couldn't download it. Try again on your home Wi-Fi.")
        }
        state = Updating.Installing
        if (!withContext(Dispatchers.IO) { isUpdate(context, apk, app) }) return Updating.Failed(NOT_INSTALLED)
        return when (installer(context).install(apk)) {
            Installer.Result.DONE, Installer.Result.DECLINED -> Updating.Idle
            Installer.Result.FAILED ->
                if (PhoneState.isSamsung) Updating.Failed("$NOT_INSTALLED. If Auto Blocker is on, turn it off.", blocked = true) else Updating.Failed(NOT_INSTALLED)
        }
    }

    fun stop() {
        job?.cancel()
        state = Updating.Idle
    }

    companion object {
        private const val TAG = "Updater"
        private const val NOT_INSTALLED = "Couldn't install it"

        internal var installer: (Context) -> Installer = ::PhoneInstaller

        fun file(context: Context) = File(context.cacheDir, "update/cairn.apk")

        /** One that was left behind: the app was closed, or it's the new version now. */
        fun clear(context: Context) {
            file(context).delete()
        }

        /** Whether it's what the server said, a newer version of this app, from whoever made this one. */
        fun isUpdate(context: Context, apk: File, app: PhoneApp): Boolean {
            if (apk.length() != app.propertySize.toLong()) return false
            val packages = context.packageManager
            val signers = PackageManager.GET_SIGNING_CERTIFICATES
            val new = packages.getPackageArchiveInfo(apk.path, signers) ?: return false
            val own = packages.getPackageInfo(context.packageName, signers)
            return new.packageName == own.packageName &&
                new.longVersionCode == app.versionCode.toLong() && new.longVersionCode > own.longVersionCode &&
                own.signedBy.isNotEmpty() && new.signedBy == own.signedBy
        }

        private val PackageInfo.signedBy get() = signingInfo?.apkContentsSigners.orEmpty().map { it.toCharsString() }.toSet()
    }
}

/** Android's own installer, which asks the person unless Cairn installed itself before. */
class PhoneInstaller(private val context: Context) : Installer {
    override suspend fun install(apk: File): Installer.Result {
        val packages = context.packageManager.packageInstaller
        val id = try {
            withContext(Dispatchers.IO) { copied(packages, apk) }
        } catch (e: IOException) {
            Log.w(TAG, "session: $e")
            return Installer.Result.FAILED
        }
        val result = CompletableDeferred<Int>()
        InstallReceiver.waiting[id] = result
        try {
            // Android adds what happened to it.
            val answer = PendingIntent.getBroadcast(context, id, Intent(context, InstallReceiver::class.java), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE)
            packages.openSession(id).use { it.commit(answer.intentSender) }
            return when (val status = result.await()) {
                PackageInstaller.STATUS_SUCCESS -> Installer.Result.DONE
                PackageInstaller.STATUS_FAILURE_ABORTED -> Installer.Result.DECLINED
                else -> Installer.Result.FAILED.also { Log.w(TAG, "status $status") }
            }
        } catch (e: IOException) {
            Log.w(TAG, "commit: $e")
            return Installer.Result.FAILED
        } finally {
            InstallReceiver.waiting.remove(id)
            InstallReceiver.question.value = null
        }
    }

    private fun copied(packages: PackageInstaller, apk: File): Int {
        val wanted = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            setSize(apk.length())
            setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val id = packages.createSession(wanted)
        try {
            packages.openSession(id).use { session ->
                session.openWrite("cairn", 0, apk.length()).use { to ->
                    apk.inputStream().use { it.copyTo(to) }
                    session.fsync(to)
                }
            }
        } catch (e: IOException) {
            packages.abandonSession(id)
            throw e
        }
        return id
    }

    private companion object {
        const val TAG = "PhoneInstaller"
    }
}

/** Hears from Android how an installation goes. */
class InstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val session = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            question.value = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)
        } else {
            waiting[session]?.complete(status)
        }
    }

    companion object {
        internal val waiting = ConcurrentHashMap<Int, CompletableDeferred<Int>>()

        /** Android's question to the person. The open app shows it. */
        val question = MutableStateFlow<Intent?>(null)
    }
}
