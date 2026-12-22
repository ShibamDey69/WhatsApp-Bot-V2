module.exports = {
  apps: [
    {
      name: "SHIBAM",
      script: "src/index.js",
      instances: "1",
      interpreter: "bun",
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
        OWNER_NUMBER: "917047584741", // Replace with your WhatsApp number
      },
    },
  ],
};
