// Trusted Pipeline from SCM. The agent connects to the Docker host over SSH.
pipeline {
    agent { label 'docker-host' }
    options { disableConcurrentBuilds() }
    parameters {
        booleanParam(name: 'SNAPSHOT', defaultValue: false,
                     description: 'Include snapshots (latest-SNAPSHOT instead of latest)')
    }
    stages {
        stage('Deploy server') {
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
