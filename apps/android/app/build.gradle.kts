plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.openapi.generator)
}

// API payload data classes are generated from the shared OpenAPI document (SPEC §9), never
// written by hand. Only models: the HTTP layer is the small hand-written CairnApi.kt.
val openApiSpec = rootProject.file("../../packages/shared/openapi.json")
val generatedApiDir = layout.buildDirectory.dir("generated/openapi")

openApiGenerate {
    generatorName.set("kotlin")
    inputSpec.set(openApiSpec.absolutePath)
    outputDir.set(generatedApiDir.get().asFile.absolutePath)
    modelPackage.set("app.cairn.android.api.model")
    globalProperties.set(mapOf("models" to "", "modelDocs" to "false", "modelTests" to "false"))
    // An alert's message is made to be shown as it is, so one with an id that's new here shows too.
    schemaMappings.set(mapOf("AlertId" to "kotlin.String"))
    // The serializer can't read the generator's own choices, BigDecimal and URI.
    typeMappings.set(mapOf("number" to "kotlin.Double", "URI" to "kotlin.String"))
    // Setup asks for some of the settings. Types without a name are called after what has them first, which is that.
    inlineSchemaNameMappings.set(mapOf("SetupRequest_checkin_times" to "SettingsCheckinTimes", "SetupRequest_checkins_on" to "SettingsCheckinsOn"))
    configOptions.set(
        mapOf(
            "serializationLibrary" to "kotlinx_serialization",
            "dateLibrary" to "string",
            "enumPropertyNaming" to "UPPERCASE",
            "sourceFolder" to "src/main/kotlin",
        ),
    )
}

// One version for all of Cairn: the root package.json's. Android compares the number, so 1.2.3 is 1002003.
val cairnVersion = providers.fileContents(rootProject.layout.projectDirectory.file("../../package.json")).asText
    .map { Regex(""""version"\s*:\s*"(\d+)\.(\d+)\.(\d+)"""").find(it)?.destructured ?: error("No version like 1.2.3 in package.json") }
    .get()
    .let { (major, minor, patch) -> "$major.$minor.$patch" to major.toInt() * 1_000_000 + minor.toInt() * 1_000 + patch.toInt() }

// -Pedition=test: installs next to the real one.
val testEdition = when (val edition = providers.gradleProperty("edition").orNull) {
    null -> false
    "test" -> true
    else -> error("Unknown edition: $edition")
}

android {
    namespace = "app.cairn.android"
    compileSdk {
        version = release(37) { minorApiLevel = 1 }
    }

    defaultConfig {
        // Not the namespace: another app has that one in the Play Store.
        applicationId = if (testEdition) "app.cairn.planner.test" else "app.cairn.planner"
        resValue("string", "app_name", if (testEdition) "Cairn Test" else "Cairn")
        minSdk = 31
        targetSdk = 37
        versionName = cairnVersion.first
        versionCode = cairnVersion.second
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // The owner's phone runs this build, which scrolls smoother than debug. Same key as
            // debug, so either installs over the other. The installer's build signs it again with the
            // real one.
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    lint {
        // What the oldest Android doesn't have, which the compiler lets through.
        checkOnly += "NewApi"
    }

    buildFeatures {
        compose = true
        resValues = true
    }

    testOptions {
        unitTests {
            // Screens need the app's fonts, icons and theme.
            isIncludeAndroidResources = true
            all {
                // Screenshots are compared with src/test/screenshots; -PupdateScreenshots saves new ones.
                val update = providers.gradleProperty("updateScreenshots").isPresent
                val android12 = providers.gradleProperty("android12").isPresent
                check(!update || !android12) { "The pictures are from the newest Android" }
                it.systemProperty("roborazzi.test.record", update)
                it.systemProperty("roborazzi.test.verify", !update)
                it.systemProperty("robolectric.pixelCopyRenderMode", "hardware")
                // The newest Android, or with -Pandroid12 the oldest that the app runs on.
                it.systemProperty("robolectric.enabledSdks", if (android12) "31" else "37")
                it.maxHeapSize = "2g"
            }
        }
    }
}

androidComponents {
    onVariants { variant ->
        variant.sources.kotlin?.addStaticSourceDirectory("build/generated/openapi/src/main/kotlin")
    }
}

tasks.named("preBuild") { dependsOn(tasks.named("openApiGenerate")) }

dependencies {
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.material3)
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.tooling.preview)
    debugImplementation(libs.compose.ui.tooling)
    implementation(libs.activity.compose)
    implementation(libs.lifecycle.viewmodel.compose)
    implementation(libs.core.ktx)
    implementation(libs.datastore.preferences)
    implementation(libs.okhttp)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.work.runtime)
    implementation(libs.glance.appwidget)
    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(libs.roborazzi)
    constraints {
        testImplementation(libs.espresso.core) { because("Roborazzi brings 3.5.1, which doesn't run on Android 17") }
    }
}
