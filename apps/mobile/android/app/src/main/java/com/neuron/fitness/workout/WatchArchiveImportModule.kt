package com.neuron.fitness.workout

import android.app.Activity
import android.content.Intent
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.util.concurrent.Executors

/** Owner-selected, one-time document read. No storage, network or persistent URI permission. */
class WatchArchiveImportModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private val lock = Any()
    private var pending: Promise? = null
    private val io = Executors.newSingleThreadExecutor()
    private val listener = object : BaseActivityEventListener() {
        override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
            if (requestCode != REQUEST_CODE) return
            val promise = synchronized(lock) { pending } ?: return
            if (resultCode != Activity.RESULT_OK) {
                complete(promise) { promise.resolve(null) }
                return
            }
            val uri = data?.data
            if (uri == null || uri.scheme != "content") {
                complete(promise) { promise.reject("ARCHIVE_URI", "Choose a JSON archive through the system document picker.") }
                return
            }
            try { io.execute {
                try {
                    val bytes = context.contentResolver.openInputStream(uri)?.use { input ->
                        val output = ByteArrayOutputStream()
                        val buffer = ByteArray(8192)
                        while (true) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            check(output.size() + read <= MAX_BYTES) { "Archive exceeds the 16 MiB import limit." }
                            output.write(buffer, 0, read)
                        }
                        output.toByteArray()
                    } ?: error("The selected document could not be opened.")
                    val decoder = Charsets.UTF_8.newDecoder()
                        .onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT)
                    val text = decoder.decode(ByteBuffer.wrap(bytes)).toString()
                    complete(promise) { promise.resolve(text) }
                } catch (error: Exception) {
                    complete(promise) { promise.reject("ARCHIVE_READ", error.message ?: "Could not read this archive.") }
                }
            } } catch (_: java.util.concurrent.RejectedExecutionException) {
                complete(promise) { promise.reject("ARCHIVE_CLOSED", "File selection was interrupted. Reopen Neuron and try again.") }
            }
        }
    }

    init { context.addActivityEventListener(listener) }
    override fun getName() = "NeuronWatchArchiveImport"

    @ReactMethod fun pick(promise: Promise) {
        synchronized(lock) {
            if (pending != null) {
                promise.reject("ARCHIVE_BUSY", "Finish the current file selection first.")
                return
            }
            pending = promise
        }
        context.runOnUiQueueThread {
            try {
                val activity = context.currentActivity ?: error("Open Neuron before selecting a file.")
                check(!activity.isFinishing && !activity.isDestroyed) { "Open Neuron before selecting a file." }
                activity.startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("application/json", "text/plain", "application/octet-stream"))
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }, REQUEST_CODE)
            } catch (error: Exception) {
                complete(promise) { promise.reject("ARCHIVE_PICKER", error.message ?: "No document picker is available.") }
            }
        }
    }

    private fun complete(promise: Promise, result: () -> Unit) {
        synchronized(lock) {
            if (pending !== promise) return
            pending = null
            result()
        }
    }

    override fun invalidate() {
        context.removeActivityEventListener(listener)
        synchronized(lock) {
            pending?.reject("ARCHIVE_CLOSED", "File selection was interrupted. Choose the file again after reopening Neuron.")
            pending = null
        }
        io.shutdownNow()
        super.invalidate()
    }

    companion object {
        private const val REQUEST_CODE = 7311
        private const val MAX_BYTES = 16 * 1024 * 1024
    }
}
