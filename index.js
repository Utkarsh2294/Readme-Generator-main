// server.js
const express = require('express');
const cors = require('cors');
const axios = require('axios');
const { GoogleGenerativeAI } = require('@google/generative-ai');
require('dotenv').config();

// Initialization and Configuration 

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.json());
app.use(cors({
    origin: ['https://ai-readme-generator.tushr.xyz'],
    credentials: true,
    methods: ['*'],
    allowedHeaders: ['*']
}));

// Initialize Gemini AI
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({ model: 'gemini-1.5-pro' });

const CONTEXT_MAX_TOKENS = 30000; // Gemini has larger context window
const GITHUB_API_BASE = 'https://api.github.com';

// Helper Functions 


function countTokens(text) {
    return Math.floor(text.length / 4);
}


function parseGitHubUrl(url) {
    try {
        const urlObj = new URL(url);
        const pathParts = urlObj.pathname.split('/').filter(part => part);
        
        if (pathParts.length >= 2 && urlObj.hostname === 'github.com') {
            return {
                owner: pathParts[0],
                repo: pathParts[1].replace('.git', '')
            };
        }
        throw new Error('Invalid GitHub URL format');
    } catch (error) {
        throw new Error('Invalid GitHub URL format');
    }
}


async function getRepositoryInfo(owner, repo) {
    try {
        const headers = {};
        if (process.env.GITHUB_TOKEN) {
            headers.Authorization = `token ${process.env.GITHUB_TOKEN}`;
        }

        const response = await axios.get(`${GITHUB_API_BASE}/repos/${owner}/${repo}`, { headers });
        return response.data;
    } catch (error) {
        if (error.response?.status === 404) {
            throw new Error('Repository not found or is private');
        }
        throw new Error(`Failed to fetch repository info: ${error.message}`);
    }
}


async function getRepositoryContents(owner, repo, path = '') {
    try {
        const headers = {};
        if (process.env.GITHUB_TOKEN) {
            headers.Authorization = `token ${process.env.GITHUB_TOKEN}`;
        }

        const response = await axios.get(`${GITHUB_API_BASE}/repos/${owner}/${repo}/contents/${path}`, { headers });
        return response.data;
    } catch (error) {
        if (error.response?.status === 404) {
            return [];
        }
        throw new Error(`Failed to fetch repository contents: ${error.message}`);
    }
}


async function getFileContent(owner, repo, path) {
    try {
        const headers = {};
        if (process.env.GITHUB_TOKEN) {
            headers.Authorization = `token ${process.env.GITHUB_TOKEN}`;
        }

        const response = await axios.get(`${GITHUB_API_BASE}/repos/${owner}/${repo}/contents/${path}`, { headers });
        
        if (response.data.type === 'file' && response.data.content) {
            return Buffer.from(response.data.content, 'base64').toString('utf-8');
        }
        return null;
    } catch (error) {
        console.log(`Could not read file ${path}: ${error.message}`);
        return null;
    }
}


function shouldIgnoreFile(fileName, filePath) {
    
    const filesToIgnore = [
        '.lock', '.log', '.md', '.txt', '.json', '.yml', '.yaml', '.xml', '.csv', '.env',
        'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml',
        'tailwind.config.js', 'postcss.config.js', 'next.config.js', 'vite.config.js',
        'svelte.config.js', 'nuxt.config.js', 'remix.config.js', 'astro.config.mjs',
        'tsconfig.json', 'jsconfig.json', '.eslintrc.json', '.prettierrc', '.babelrc'
    ];
    

    const dirsToIgnore = [
        '.git', '.github', 'node_modules', 'dist', 'build', '__pycache__', 'venv', 'target',
        'docs', '.next', '.svelte-kit',
        'components', 'ui', 'pages', 'views', 'styles', 'assets', 'public',
        '__tests__', 'cypress', 'e2e'
    ];
    
    
    const extensionsToIgnore = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.ico', '.webp', '.css', '.scss', '.less'];
    
    
    const testSuffixes = ['.test.js', '.spec.js', '.test.ts', '.spec.ts', '.test.jsx', '.spec.jsx', '.test.tsx', '.spec.tsx'];

    
    const pathParts = filePath.split('/');
    if (pathParts.some(part => dirsToIgnore.includes(part))) {
        return true;
    }

    // Check against exact file names and test file suffixes
    if (filesToIgnore.includes(fileName) || testSuffixes.some(suffix => fileName.endsWith(suffix))) {
        return true;
    }
    
    // Check against extensions
    if (extensionsToIgnore.some(ext => fileName.endsWith(ext))) {
        return true;
    }

    return false;
}


async function crawlRepositoryFromGitHub(owner, repo, path = '', allFiles = []) {
    try {
        const contents = await getRepositoryContents(owner, repo, path);
        
        if (!Array.isArray(contents)) {
            return allFiles;
        }

        for (const item of contents) {
            const itemPath = path ? `${path}/${item.name}` : item.name;
            
            if (item.type === 'dir') {
                // Recursively process directories
                if (!shouldIgnoreFile(item.name, itemPath)) {
                    await crawlRepositoryFromGitHub(owner, repo, itemPath, allFiles);
                }
            } else if (item.type === 'file') {
                // Process files
                if (!shouldIgnoreFile(item.name, itemPath)) {
                    // Check file size (GitHub API provides size in bytes)
                    if (item.size > 1024 * 1024) { // 1MB limit
                        console.log(`  - Skipping large file: ${itemPath}`);
                        continue;
                    }

                    const content = await getFileContent(owner, repo, itemPath);
                    if (content && content.trim()) {
                        allFiles.push({
                            path: itemPath,
                            content: content
                        });
                        console.log(`  - Successfully read file: ${itemPath}`);
                    }
                }
            }
        }
        
        return allFiles;
    } catch (error) {
        console.error(`Error crawling repository: ${error.message}`);
        return allFiles;
    }
}


function formatFilesForAI(files) {
    return files.map(file => {
        const header = `--- File: ${file.path} ---\n`;
        return header + file.content;
    }).join('\n\n');
}

function isValidUrl(string) {
    try {
        const url = new URL(string);
        return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
        return false;
    }
}

//API Endpoints 


app.get('/health', (req, res) => {
    res.json({ 
        status: 'OK', 
        timestamp: new Date().toISOString(),
        apis: {
            github: !!process.env.GITHUB_TOKEN,
            gemini: !!process.env.GEMINI_API_KEY
        }
    });
});


app.post('/generate-readme', async (req, res) => {
    const { repo_url } = req.body;

    try {
        // Validate input
        if (!repo_url || typeof repo_url !== 'string') {
            return res.status(400).json({
                error: 'repo_url is required and must be a valid URL string'
            });
        }

        if (!isValidUrl(repo_url)) {
            return res.status(400).json({
                error: 'Invalid URL format'
            });
        }

        // Parse GitHub URL
        const { owner, repo } = parseGitHubUrl(repo_url);
        console.log(`Processing repository: ${owner}/${repo}`);

        // Get repository information
        const repoInfo = await getRepositoryInfo(owner, repo);
        console.log(`Repository found: ${repoInfo.name} - ${repoInfo.description}`);

        // Crawl repository contents
        console.log('Starting repository crawl...');
        const files = await crawlRepositoryFromGitHub(owner, repo);

        if (files.length === 0) {
            return res.status(400).json({
                error: 'No readable code files were found in the repository.'
            });
        }

        console.log(`Found ${files.length} files to process`);

        // Format files for AI processing
        const codeContent = formatFilesForAI(files);

        // Handle token counting and content truncation
        const tokenCount = countTokens(codeContent);
        let truncationNote = '';
        let finalCodeContent = codeContent;
        
        if (tokenCount > CONTEXT_MAX_TOKENS) {
            console.log(`Context too long (${tokenCount} tokens). Truncating to ${CONTEXT_MAX_TOKENS} tokens.`);
            const maxChars = CONTEXT_MAX_TOKENS * 4;
            finalCodeContent = codeContent.substring(0, maxChars);
            truncationNote = 'Note: The following codebase is a partial snapshot of the repository, truncated due to length constraints.';
        }

        // Generate README using Gemini AI
        const prompt = `
${truncationNote}

Based on the GitHub repository information and codebase provided below, generate a comprehensive and well-structured README.md file in Markdown format.

Repository Information:
- Name: ${repoInfo.name}
- Description: ${repoInfo.description || 'No description provided'}
- Language: ${repoInfo.language || 'Not specified'}
- Stars: ${repoInfo.stargazers_count || 0}
- Forks: ${repoInfo.forks_count || 0}

The README should include the following sections:
1. **Project Title**: Use the repository name or create an appropriate and catchy title.
2. **Description**: A detailed explanation of what the project does, its purpose, and its key features.
3. **Features**: A bulleted list of the main functionalities.
4. **Installation**: A clear, step-by-step guide on how to install and set up the project. Provide commands in code blocks.
5. **Usage**: Instructions on how to run the application and examples of how to use it.
6. **Technologies Used**: List the main technologies, frameworks, and libraries used.
7. **Contributing**: Brief guidelines for contributing to the project.
8. **License**: Mention the license if available.

Here is the codebase:
${finalCodeContent}

Please generate a professional and comprehensive README.md file.
        `;

        console.log('Generating README with Gemini AI...');
        const result = await model.generateContent(prompt);
        const response = await result.response;
        const generatedReadme = response.text();
        
        console.log('README generated successfully.');

        res.json({ 
            readme: generatedReadme,
            repository_info: {
                name: repoInfo.name,
                description: repoInfo.description,
                language: repoInfo.language,
                stars: repoInfo.stargazers_count,
                forks: repoInfo.forks_count
            }
        });

    } catch (error) {
        console.error('Error in generate-readme endpoint:', error);
        
        if (error.message.includes('Repository not found')) {
            return res.status(404).json({
                error: 'Repository not found or is private. Make sure the URL is correct and the repository is publicly accessible.'
            });
        }
        
        if (error.message.includes('Invalid GitHub URL')) {
            return res.status(400).json({
                error: 'Invalid GitHub repository URL. Please provide a valid GitHub repository URL.'
            });
        }

        if (error.message.includes('API quota exceeded')) {
            return res.status(429).json({
                error: 'API rate limit exceeded. Please try again later.'
            });
        }
        
        return res.status(500).json({
            error: `An unexpected error occurred: ${error.message}`
        });
    }
});

// Error Handling Middleware 

app.use((err, req, res, next) => {
    console.error('Unhandled error:', err);
    res.status(500).json({
        error: 'Internal server error'
    });
});

//  Start Server 

app.listen(PORT, () => {
    console.log(`AI README Generator API running on port ${PORT}`);
    console.log(`Health check available at http://localhost:${PORT}/health`);
    
    if (!process.env.GEMINI_API_KEY) {
        console.warn('WARNING: GEMINI_API_KEY not found in environment variables');
    }
    
    if (!process.env.GITHUB_TOKEN) {
        console.warn('WARNING: GITHUB_TOKEN not found in environment variables (optional but recommended for higher rate limits)');
    }
});

module.exports = app;