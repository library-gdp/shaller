// Trusted release job, configured as Pipeline from SCM.
pipeline {
    agent { label 'docker-host' }
    options {
        disableConcurrentBuilds()
        disableRestartFromStage()
        skipDefaultCheckout()
    }
    parameters {
        booleanParam(name: 'ENABLE_PUSH', defaultValue: false, description: 'Configure Firebase for Android and server')
        string(name: 'CONTAINER_REPOSITORY', defaultValue: 'shaller/server',
               description: 'Repository path within the configured registry')
    }

    stages {
        stage('Android') {
            agent {
                docker {
                    reuseNode true
                    image "${env.ANDROID_IMAGE}"
                }
            }
            stages {
                stage('Prepare') {
                    steps {
                        deleteDir()
                        checkout scm
                        script {
                            env.REVISION = sh(script: 'git rev-parse HEAD', returnStdout: true).trim()
                            sh 'test "$REVISION" = "$(git rev-parse --verify refs/remotes/origin/main)"'
                            if (!(env.APP_ORIGIN ==~ /https:\/\/[a-z0-9.-]+/) || !env.PROD_HOST ||
                                    !(env.PROD_PORT ==~ /[1-9][0-9]{0,4}/) || env.PROD_PORT.toInteger() > 65535) {
                                error('Configure APP_ORIGIN, PROD_HOST and PROD_PORT')
                            }
                            env.APP_VERSION = readFile('VERSION').trim()
                            if (!(env.APP_VERSION ==~ /(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)/)) {
                                error('VERSION must be MAJOR.MINOR.PATCH')
                            }
                            env.RELEASE_TAG = "v${env.APP_VERSION}"
                            if (!(params.CONTAINER_REPOSITORY ==~ /[a-z0-9]+(?:[._\/-][a-z0-9]+)*/)) {
                                error('Invalid container repository path')
                            }
                            if (!env.CONTAINER_REGISTRY || !env.RELEASE_IMAGE || !(env.DOCKER_GID ==~ /[0-9]+/)) {
                                error('Configure CONTAINER_REGISTRY, RELEASE_IMAGE and DOCKER_GID')
                            }
                            env.SERVER_IMAGE = "${env.CONTAINER_REGISTRY}/${params.CONTAINER_REPOSITORY}:${env.RELEASE_TAG}"
                            for (path in ['apps/web/Dockerfile', 'package-lock.json', 'apps/mobile/android/gradlew']) {
                                if (!fileExists(path)) {
                                    error("Missing build input: ${path}")
                                }
                            }
                        }
                        sh 'git archive -o source.tar "$REVISION"'
                        stash name: 'source', includes: 'source.tar'
                    }
                }
                stage('Build APK') {
                    steps {
                        withCredentials([
                            file(credentialsId: 'android-keystore', variable: 'KEYSTORE'),
                            string(credentialsId: 'android-store-password', variable: 'STORE_PASSWORD'),
                            string(credentialsId: 'android-key-alias', variable: 'KEY_ALIAS'),
                            string(credentialsId: 'android-key-password', variable: 'KEY_PASSWORD')
                        ]) {
                            script {
                                if (params.ENABLE_PUSH) {
                                    withCredentials([file(credentialsId: 'firebase-google-services', variable: 'GOOGLE_SERVICES_JSON')]) {
                                        sh 'sh ci/android.sh'
                                    }
                                } else {
                                    sh 'unset GOOGLE_SERVICES_JSON; sh ci/android.sh'
                                }
                            }
                        }
                        stash name: 'links', includes: 'dist/assetlinks.json'
                        stash name: 'apk', includes: "dist/shaller-${env.RELEASE_TAG}.apk"
                    }
                }
            }
        }

        stage('Server and release') {
            agent {
                docker {
                    reuseNode true
                    image "${env.RELEASE_IMAGE}"
                    args "--group-add ${env.DOCKER_GID} -v /var/run/docker.sock:/var/run/docker.sock"
                }
            }
            stages {
                stage('Build server image') {
                    steps {
                        deleteDir()
                        unstash 'source'
                        unstash 'links'
                        sh '''
                            mkdir server-context
                            tar xf source.tar -C server-context
                            mkdir -p server-context/apps/web/public/.well-known
                            cp dist/assetlinks.json server-context/apps/web/public/.well-known/
                            docker build -t "$SERVER_IMAGE" -f server-context/apps/web/Dockerfile \\
                                --build-arg APP_VERSION="$APP_VERSION" \\
                                --label org.opencontainers.image.revision="$REVISION" server-context
                        '''
                    }
                }
                stage('Publish') {
                    steps {
                        unstash 'apk'
                        archiveArtifacts artifacts: "dist/shaller-${env.RELEASE_TAG}.apk", fingerprint: true
                        withCredentials([string(credentialsId: 'github-release', variable: 'GH_TOKEN')]) {
                            sh '''
                                gh api --method POST repos/library-gdp/shaller/git/refs \\
                                    -f ref="refs/tags/$RELEASE_TAG" -f sha="$REVISION"
                            '''
                        }
                        withCredentials([usernamePassword(credentialsId: 'registry-push',
                                usernameVariable: 'REGISTRY_USER', passwordVariable: 'REGISTRY_PASSWORD')]) {
                            sh '''
                                set +x
                                DOCKER_CONFIG=$(mktemp -d)
                                export DOCKER_CONFIG
                                trap 'rm -rf "$DOCKER_CONFIG"' EXIT
                                printf '%s' "$REGISTRY_PASSWORD" | docker login "$CONTAINER_REGISTRY" \\
                                    --username "$REGISTRY_USER" --password-stdin
                                docker push "$SERVER_IMAGE" > push.log
                                cat push.log
                                awk '/ digest: sha256:/ {print $3}' push.log > digest
                            '''
                        }
                        withCredentials([string(credentialsId: 'github-release', variable: 'GH_TOKEN')]) {
                            script {
                                def digest = readFile('digest').trim()
                                if (!(digest ==~ /sha256:[a-f0-9]{64}/)) {
                                    error('Missing pushed image digest')
                                }
                                env.DEPLOY_IMAGE = "${env.CONTAINER_REGISTRY}/${params.CONTAINER_REPOSITORY}@${digest}"
                            }
                            archiveArtifacts artifacts: 'digest', fingerprint: true
                            sh '''
                                gh release create "$RELEASE_TAG" --verify-tag --repo library-gdp/shaller \\
                                    --title "$RELEASE_TAG" --notes "$SERVER_IMAGE ($REVISION) $DEPLOY_IMAGE" \\
                                    "dist/shaller-$RELEASE_TAG.apk"
                            '''
                        }
                    }
                }
            }
        }

        stage('Deploy Production') {
            agent {
                docker {
                    reuseNode true
                    image 'node:24.20.0-bookworm'
                    args '--add-host=host.docker.internal:host-gateway -v /etc/passwd:/etc/passwd:ro'
                }
            }
            steps {
                withCredentials([
                    sshUserPrivateKey(credentialsId: 'shaller-prod-ssh', keyFileVariable: 'PROD_KEY', usernameVariable: 'PROD_USER'),
                    file(credentialsId: 'shaller-prod-known-hosts', variable: 'PROD_KNOWN_HOSTS')
                ]) {
                    dir('server-context') {
                        sh 'bash ci/production.sh'
                    }
                }
            }
        }
    }
    post {
        cleanup { deleteDir() }
    }
}
