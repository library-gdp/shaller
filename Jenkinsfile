// Trusted Pipeline from SCM on the deployment host.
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
                withCredentials([usernamePassword(credentialsId: 'gdp-docker-common-credentials',
                        usernameVariable: 'DOCKERHUB_USERNAME', passwordVariable: 'DOCKERHUB_PASSWORD')]) {
                    sh "bash ci/deploy.sh ${params.SNAPSHOT}"
                }
            }
        }
    }
}
