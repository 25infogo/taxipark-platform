// pm2: pm2 start deploy/ecosystem.config.js && pm2 save && pm2 startup
module.exports = {
  apps: [{
    name: 'taxipark-api',
    cwd: '/opt/taxipark/backend',
    script: 'dist/main.js',
    node_args: '-r dotenv/config',
    env: { NODE_ENV: 'production' },
    max_memory_restart: '1G',
    out_file: '/var/log/taxipark/api.log',
    error_file: '/var/log/taxipark/api-error.log',
  }],
};
