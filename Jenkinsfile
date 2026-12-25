// Trusted release job, configured as Pipeline from SCM.
pipeline {
    agent none
    options {
        disableConcurrentBuilds()
        skipDefaultCheckout()
    }
    parameters {
        string(name: 'CONTAINER_REPOSITORY', defaultValue: 'shaller/server',
               description: 'Repository path within the configured registry')
    }

    stages {
        stage('Android') {
            agent {
                docker {
                    label 'docker-host'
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
                            sh 'sh ci/android.sh'
                        }
                        stash name: 'apk', includes: "dist/shaller-${env.RELEASE_TAG}.apk"
                    }
                }
            }
        }

        stage('Server and release') {
            agent {
                docker {
                    label 'docker-host'
                    image "${env.RELEASE_IMAGE}"
                    args "--group-add ${env.DOCKER_GID} -v /var/run/docker.sock:/var/run/docker.sock"
                }
            }
            stages {
                stage('Build server image') {
                    steps {
                        deleteDir()
                        unstash 'source'
                        sh '''
                            mkdir server-context
                            tar xf source.tar -C server-context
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
                                docker push "$SERVER_IMAGE"
                            '''
                        }
                        withCredentials([string(credentialsId: 'github-release', variable: 'GH_TOKEN')]) {
                            sh '''
                                gh release create "$RELEASE_TAG" --verify-tag --repo library-gdp/shaller \\
                                    --title "$RELEASE_TAG" --notes "$SERVER_IMAGE ($REVISION)" \\
                                    "dist/shaller-$RELEASE_TAG.apk"
                            '''
                        }
                    }
                }
            }
        }
    }
}
