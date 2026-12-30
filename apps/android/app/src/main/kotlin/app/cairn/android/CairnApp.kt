package app.cairn.android

import android.app.Application
import app.cairn.android.voice.Playback

class CairnApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Clock.read(this)
        HomeRoute.start(this)
        Playback.clear(this)
        Updater.clear(this)
    }
}
