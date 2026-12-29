// Trusted Pipeline from SCM. Only the SSH client runs in the deployment container.
pipeline {
    agent { label 'docker-host' }
    options {
        disableConcurrentBuilds()
        timeout(time: 60, unit: 'MINUTES')
    }
    environment {
        AGENT_UID = "${sh(script: 'id -u', returnStdout: true).trim()}"
    }
    parameters {
        booleanParam(name: 'SNAPSHOT', defaultValue: false,
                     description: 'Include snapshots (latest-SNAPSHOT instead of latest)')
    }
    stages {
        stage('Deploy server') {
            agent {
                dockerfile {
                    dir 'ci/ssh'
                    additionalBuildArgs "--build-arg AGENT_UID=${env.AGENT_UID}"
                    args '--add-host=host.docker.internal:host-gateway'
                    reuseNode true
                }
            }
            steps {
                withCredentials([
                    sshUserPrivateKey(credentialsId: 'shaller-prod-ssh',
                        keyFileVariable: 'PROD_KEY', usernameVariable: 'PROD_USER'),
                    file(credentialsId: 'shaller-prod-known-hosts', variable: 'PROD_KNOWN_HOSTS'),
                    usernamePassword(credentialsId: 'gdp-docker-common-credentials',
                        usernameVariable: 'DOCKERHUB_USERNAME', passwordVariable: 'DOCKERHUB_PASSWORD')
                ]) {
                    sh 'bash ci/deploy-ssh.sh "$SNAPSHOT"'
                }
            }
        }
    }
}
