/* media.js — SkillPlayer: categories, skills, video/PDF playback, view tracking */

// ===========================================
// SkillPlayer State
// ===========================================
let currentCategory = 'Skills';
let currentSkill = null;
let currentContent = null;

// ===========================================
// DOM Elements - SkillPlayer
// ===========================================
const skillsList = document.getElementById('skills-list');
const videosGrid = document.getElementById('videos-grid');
const videoPlayer = document.getElementById('video-player');
const pdfViewer = document.getElementById('pdf-viewer');
const videoPlaceholder = document.getElementById('video-placeholder');
const videoTitle = document.getElementById('video-title');
const currentSkillTitle = document.getElementById('current-skill-title');
const categoryTitle = document.getElementById('category-title');

// ===========================================
// SkillPlayer Functions
// ===========================================

// Folder and file names come straight from the content stick, so they can hold
// spaces, brackets, apostrophes or accents. Always build URLs with spPath() and
// put names in HTML with spEsc(); clicks are handled from data-* attributes.
function spEsc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function spPath(...parts) {
    return parts.map(p => encodeURIComponent(p)).join('/');
}

// Select a category
function selectCategory(category) {
    currentCategory = category;
    currentSkill = null;

    // Update tab active state
    document.querySelectorAll('.category-tab').forEach(tab => {
        tab.classList.toggle('active', tab.dataset.category === category);
    });

    // Update category title
    categoryTitle.textContent = category;

    // Reset content area
    videosGrid.innerHTML = '';
    currentSkillTitle.textContent = 'Select a topic to see videos';
    document.getElementById('current-skill-title-french').style.display = 'inline';
    document.getElementById('current-skill-title-french').textContent = '/ Sélectionnez un sujet pour voir les vidéos';
    videoPlayer.pause();
    videoPlayer.src = '';
    videoPlayer.style.display = 'none';
    pdfViewer.src = '';
    pdfViewer.style.display = 'none';
    videoPlaceholder.style.display = 'flex';
    videoTitle.textContent = '';

    // Reset arrow to point left (at sidebar) when no skill selected
    const placeholderArrow = document.getElementById('placeholder-arrow');
    if (placeholderArrow) {
        placeholderArrow.classList.remove('point-down');
    }

    // Load skills for this category
    loadSkills();
}

// Load skills on page load
async function loadSkills() {
    try {
        const response = await fetch(`/api/media/${spPath(currentCategory)}/skills`);
        const skills = await response.json();

        if (skills.length === 0) {
            skillsList.innerHTML = `
                        <li class="empty-message">
                            <span>No items found <span class="bi-fri">/ Aucun élément</span></span>
                            <small>Add folders to content/${spEsc(currentCategory)}/</small>
                        </li>
                    `;
            return;
        }

        // skill.name is the real folder name; skill.id is only a lowercase label
        skillsList.innerHTML = skills.map(skill => {
            const iconHtml = skill.logo
                ? `<img src="/api/media/file/${spPath(currentCategory, skill.name, skill.logo)}" class="skill-logo" alt="">`
                : '<span class="skill-icon">📚</span>';
            const newBadge = skill.is_new ? '<span class="new-badge">NEW · NOUVEAU</span>' : '';

            return `
                    <li>
                        <button class="skill-btn" data-skill="${spEsc(skill.name)}">
                            ${iconHtml}
                            <span class="skill-name">${spEsc(skill.name)}</span>
                            ${newBadge}
                        </button>
                    </li>
                `}).join('');

    } catch (error) {
        console.error('Error loading skills:', error);
        skillsList.innerHTML = `<li class="error-message">${biInline('Error loading skills', 'Erreur de chargement')}</li>`;
    }
}

// Select a skill and load its content. skillFolder is the folder name on the stick.
async function selectSkill(skillFolder, skillName) {
    const skillId = skillFolder;
    skillName = skillName || skillFolder;
    currentSkill = skillFolder;

    // Stop current content and reset player
    videoPlayer.pause();
    videoPlayer.src = '';
    videoPlayer.style.display = 'none';
    pdfViewer.src = '';
    pdfViewer.style.display = 'none';

    videoPlaceholder.style.display = 'flex';
    videoTitle.textContent = '';

    // Arrow should point down to content when skill is selected
    const placeholderArrow = document.getElementById('placeholder-arrow');
    if (placeholderArrow) {
        placeholderArrow.classList.add('point-down');
    }
    currentContent = null;

    // Update active state in sidebar
    document.querySelectorAll('.skill-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.skill === skillId);
    });

    // Update title
    currentSkillTitle.textContent = skillName;
    document.getElementById('current-skill-title-french').style.display = 'none';

    // Load content for this skill
    try {
        const response = await fetch(`/api/media/${spPath(currentCategory, skillFolder)}/files`);
        const files = await response.json();

        if (files.length === 0) {
            videosGrid.innerHTML = `
                        <div class="empty-videos">
                            <span class="empty-icon">📭</span>
                            <p>No content found in this skill folder<span class="bi-fr">Aucun contenu dans ce dossier</span></p>
                            <small>Add .mp4 videos or .pdf files</small>
                        </div>
                    `;
            return;
        }

        videosGrid.innerHTML = files.map((file) => {
            const pdfIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="28" height="28">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zm-1 2l5 5h-5V4zM8.5 13h1c.55 0 1 .45 1 1v1c0 .55-.45 1-1 1h-.5v1.5H8V13h.5zm3 0h1.25c.41 0 .75.34.75.75v2.5c0 .41-.34.75-.75.75H11.5V13zm4 0H17v1h-1v.5h1v1h-1V17h-1v-4h.5zM9 14v1h.5v-1H9zm3 0v2h.5v-2h-.5z"/>
                    </svg>`;
            const videoIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="28" height="28">
                        <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 14.5v-9l6 4.5-6 4.5z"/>
                    </svg>`;
            const icon = file.type === 'pdf' ? pdfIcon : videoIcon;
            const newBadge = file.is_new ? '<span class="new-badge">NEW · NOUVEAU</span>' : '';
            return `
                    <button class="video-card" data-category="${spEsc(file.category)}" data-skill="${spEsc(file.skill)}"
                        data-file="${spEsc(file.filename)}" data-title="${spEsc(file.name)}" data-type="${spEsc(file.type)}">
                        <div class="video-card-icon">${icon}</div>
                        <div class="video-card-info">
                            <span class="video-name">${spEsc(file.name)} ${newBadge}</span>
                        </div>
                    </button>
                `}).join('');

    } catch (error) {
        console.error('Error loading content:', error);
        videosGrid.innerHTML = `<div class="error-message">${biInline('Error loading content', 'Erreur de chargement')}</div>`;
    }
}

// Play a video or show PDF
function playContent(evt, category, skill, filename, title, type) {
    const card = evt && (evt.currentTarget || evt.target) ? (evt.currentTarget || evt.target).closest('.video-card') : null;
    currentContent = { category, skill, filename, title, type };
    if (typeof kioskEvent === 'function') kioskEvent('media_play', 'skillplayer', { type, category, skill, file: filename, title });

    // Update active state
    document.querySelectorAll('.video-card').forEach(card => {
        card.classList.remove('active');
    });
    if (card) card.classList.add('active');

    // Hide placeholder
    videoPlaceholder.style.display = 'none';

    // Set source url
    const contentUrl = `/api/media/file/${spPath(category, skill, filename)}`;
    videoTitle.textContent = title;

    if (type === 'pdf') {
        // Show PDF
        videoPlayer.pause();
        videoPlayer.style.display = 'none';

        pdfViewer.src = `${contentUrl}?t=${Date.now()}#toolbar=0&navpanes=0&pagemode=none&view=FitH&scrollbar=0`;
        pdfViewer.style.display = 'block';
    } else {
        // Show Video
        pdfViewer.style.display = 'none';
        pdfViewer.src = '';

        videoPlayer.src = contentUrl;
        videoPlayer.style.display = 'block';
        videoPlayer.play();
    }

    // Scroll to viewer on mobile
    document.getElementById('video-section').scrollIntoView({ behavior: 'smooth' });

    // Track view
    trackView(category, skill, filename);
}

// Track view and update counter
async function trackView(category, skill, filename) {
    try {
        const response = await fetch('/api/media/views/increment', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ category, skill, filename })
        });
        const data = await response.json();
        document.getElementById('total-views').textContent = data.total;
    } catch (error) {
        console.error('Error tracking view:', error);
    }
}

// Load total views on page load
async function loadTotalViews() {
    try {
        const response = await fetch('/api/media/views/total');
        const data = await response.json();
        document.getElementById('total-views').textContent = data.total;
    } catch (error) {
        console.error('Error loading views:', error);
    }
}

// Load categories with NEW badges
async function loadCategories() {
    try {
        const response = await fetch('/api/media/categories');
        const categories = await response.json();
        const categoryTabs = document.getElementById('category-tabs');

        categoryTabs.innerHTML = categories.map(cat => {
            const isActive = cat.name === currentCategory ? 'active' : '';
            const newBadge = cat.is_new ? '<span class="new-badge">NEW · NOUVEAU</span>' : '';
            return `<button class="category-tab ${isActive}" data-category="${spEsc(cat.name)}">${spEsc(cat.name)} ${newBadge}</button>`;
        }).join('');
    } catch (error) {
        console.error('Error loading categories:', error);
    }
}

// Clicks for the lists above (data-* attributes, so any folder or file name is safe)
document.addEventListener('click', (e) => {
    const skillBtn = e.target.closest('.skill-btn');
    if (skillBtn && skillsList && skillsList.contains(skillBtn)) {
        selectSkill(skillBtn.dataset.skill, skillBtn.dataset.skill);
        return;
    }
    const card = e.target.closest('.video-card');
    if (card && videosGrid && videosGrid.contains(card)) {
        playContent({ currentTarget: card }, card.dataset.category, card.dataset.skill, card.dataset.file, card.dataset.title, card.dataset.type);
        return;
    }
    const tab = e.target.closest('.category-tab');
    if (tab && tab.dataset.category) selectCategory(tab.dataset.category);
});
