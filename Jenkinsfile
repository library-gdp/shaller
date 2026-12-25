// Trusted release job, configured as Pipeline from SCM.
properties([
    disableConcurrentBuilds(),
    parameters([string(name: 'CONTAINER_REPOSITORY', defaultValue: 'shaller/server',
                       description: 'Repository path within the configured registry')])
])

node('docker-host') {
    stage('Prepare') {
        deleteDir()
        checkout scm
        env.REVISION = sh(script: 'git rev-parse HEAD', returnStdout: true).trim()
        env.APP_VERSION = readFile('VERSION').trim()
        if (!(env.APP_VERSION ==~ /(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)/)) {
            error('VERSION must be MAJOR.MINOR.PATCH')
        }
        env.RELEASE_TAG = "v${env.APP_VERSION}"
        env.CONTAINER_REPOSITORY = params.CONTAINER_REPOSITORY
        if (!(env.CONTAINER_REPOSITORY ==~ /[a-z0-9]+(?:[._\/-][a-z0-9]+)*/)) {
            error('Invalid container repository path')
        }
        if (!env.CONTAINER_REGISTRY || !env.ANDROID_IMAGE) {
            error('Configure CONTAINER_REGISTRY and ANDROID_IMAGE')
        }
        for (path in ['apps/web/Dockerfile', 'package-lock.json', 'apps/mobile/android/gradlew',
                     'apps/mobile/ios/App/App.xcodeproj/project.pbxproj']) {
            if (!fileExists(path)) {
                error("Missing build input: ${path}")
            }
        }
        sh 'git archive -o source.tar HEAD'
        stash name: 'source', includes: 'source.tar'
    }
}

stage('Mobile') {
    parallel android: {
        node('docker-host') {
            deleteDir()
            unstash 'source'
            sh 'tar xf source.tar'
            docker.image(env.ANDROID_IMAGE).inside {
                withCredentials([
                    file(credentialsId: 'android-keystore', variable: 'KEYSTORE'),
                    string(credentialsId: 'android-store-password', variable: 'STORE_PASSWORD'),
                    string(credentialsId: 'android-key-alias', variable: 'KEY_ALIAS'),
                    string(credentialsId: 'android-key-password', variable: 'KEY_PASSWORD')
                ]) {
                    sh 'sh ci/android.sh'
                }
            }
            stash name: 'apk', includes: "dist/shaller-${env.RELEASE_TAG}.apk"
        }
    }, ios: {
        node('macos') {
            deleteDir()
            unstash 'source'
            sh 'tar xf source.tar'
            withCredentials([file(credentialsId: 'ios-export-options', variable: 'EXPORT_OPTIONS')]) {
                sh 'sh ci/ios.sh'
            }
            stash name: 'ipa', includes: "dist/shaller-${env.RELEASE_TAG}.ipa"
        }
    }
}

node('docker-host') {
    def server
    stage('Server') {
        deleteDir()
        unstash 'source'
        sh 'tar xf source.tar && rm source.tar'
        server = docker.build(
            "${env.CONTAINER_REGISTRY}/${env.CONTAINER_REPOSITORY}:${env.RELEASE_TAG}",
            "-f apps/web/Dockerfile --build-arg APP_VERSION=${env.APP_VERSION} " +
            "--label org.opencontainers.image.revision=${env.REVISION} ."
        )
    }
    stage('Publish') {
        unstash 'apk'
        unstash 'ipa'
        archiveArtifacts artifacts: 'dist/shaller-*', fingerprint: true
        withCredentials([string(credentialsId: 'github-release', variable: 'GH_TOKEN')]) {
            sh '''
                gh api --method POST repos/library-gdp/shaller/git/refs \
                    -f ref="refs/tags/$RELEASE_TAG" -f sha="$REVISION"
            '''
        }
        docker.withRegistry("https://${env.CONTAINER_REGISTRY}", 'registry-push') {
            server.push()
        }
        withCredentials([string(credentialsId: 'github-release', variable: 'GH_TOKEN')]) {
            sh '''
                gh release create "$RELEASE_TAG" --verify-tag --repo library-gdp/shaller \
                    --title "$RELEASE_TAG" --notes "$CONTAINER_REGISTRY/$CONTAINER_REPOSITORY:$RELEASE_TAG ($REVISION)" \
                    "dist/shaller-$RELEASE_TAG.apk" "dist/shaller-$RELEASE_TAG.ipa"
            '''
        }
    }
}
