module.exports = {
  apps: [
    {
      name: "SHIBAM",
      script: "src/index.js",
      interpreter: "node",
      interpreter_args: "",
      exec_mode: "fork",
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: "500M",
      env: {
        NODE_ENV: "development",
        SESSION_ID: "SHIBAM",
        FORCE_COLOR: "3",
        PHONE_NUMBER: "917047584741", // Replace with your phone number
        PREFIX: "!",
        OWNER: "6283140881774", // Replace with your WhatsApp number
      },
    },
  ],
};
