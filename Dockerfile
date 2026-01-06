# Use official Playwright image (includes Chromium + deps)
FROM mcr.microsoft.com/playwright:v1.41.2-jammy

# Set working directory
WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies
RUN npm install

# Install Playwright browser (safety)
RUN npx playwright install chromium

# Copy app source
COPY . .

# Environment variables will be injected at runtime
ENV NODE_ENV=production

# Start watcher
CMD ["npm", "start"]
