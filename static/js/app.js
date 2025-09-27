// PII-Remover JavaScript Application

let currentEntities = [];
let currentText = '';
let originalText = '';
let currentEditingEntity = null;

// Initialize the application
document.addEventListener('DOMContentLoaded', function() {
    initializeEventListeners();
    loadSystemInfo();
});

function initializeEventListeners() {
    // Main process button
    document.getElementById('process-btn').addEventListener('click', processText);

    // Anonymization radio buttons
    document.querySelectorAll('input[name="anonymize"]').forEach(radio => {
        radio.addEventListener('change', handleAnonymizationChoice);
    });

    // Button event listeners
    document.getElementById('proceed-anonymize-btn').addEventListener('click', showAnonymizationOptions);
    document.getElementById('reprocess-btn').addEventListener('click', backToEdit);
    document.getElementById('apply-anonymization-btn').addEventListener('click', applyAnonymization);
    document.getElementById('copy-original-btn').addEventListener('click', () => copyToClipboard('original'));
    document.getElementById('copy-modified-btn').addEventListener('click', () => copyToClipboard('modified'));
    document.getElementById('copy-anonymized-btn').addEventListener('click', () => copyToClipboard('anonymized'));
    document.getElementById('start-over-btn').addEventListener('click', startOver);

    // Entity edit modal buttons
    document.getElementById('save-entity-btn').addEventListener('click', saveEntityChanges);
    document.getElementById('delete-entity-btn').addEventListener('click', deleteEntity);

    // Save note functionality
    document.getElementById('save-note-btn').addEventListener('click', showSaveNoteModal);
    document.getElementById('confirm-save-note-btn').addEventListener('click', saveNote);

    // Dictionary management
    document.getElementById('delete-dict-btn').addEventListener('click', deleteDictionary);
    document.getElementById('confirm-delete-dict-btn').addEventListener('click', confirmDeleteDictionary);

    // Relationship radio button handlers
    document.querySelectorAll('input[name="relationships"]').forEach(radio => {
        radio.addEventListener('change', handleRelationshipChoice);
    });

    // Enter key support for text input
    document.getElementById('input-text').addEventListener('keydown', function(e) {
        if (e.ctrlKey && e.key === 'Enter') {
            processText();
        }
    });
}

async function processText() {
    const textInput = document.getElementById('input-text');
    const text = textInput.value.trim();

    if (!text) {
        alert('Please enter some text to process.');
        return;
    }

    // Show loading state
    showLoading(true);
    setButtonState('process-btn', true);

    try {
        const response = await fetch('/process_text', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ text: text })
        });

        const data = await response.json();

        if (data.success) {
            originalText = text;
            currentText = data.processed_text;
            currentEntities = data.entities;

            // Show chunk information
            if (data.num_chunks > 1) {
                document.getElementById('chunk-info').innerHTML =
                    `<i class="text-warning">ℹ️ ${data.chunks_info}</i>`;
                document.getElementById('chunk-info').style.display = 'block';
            }

            // Display entities for review
            displayEntitiesForReview();
            showSection('entity-review-section');
        } else {
            alert('Error: ' + data.error);
        }
    } catch (error) {
        console.error('Error processing text:', error);
        alert('An error occurred while processing the text. Please try again.');
    } finally {
        showLoading(false);
        setButtonState('process-btn', false);
    }
}

function displayEntitiesForReview() {
    const highlightedTextDiv = document.getElementById('highlighted-text');

    if (currentEntities.length === 0) {
        // No entities detected - skip to final output
        highlightedTextDiv.innerHTML = `
            <div class="text-center text-success py-4">
                <p><strong>✅ No PII entities detected!</strong></p>
                <p class="small">The text appears to be clean of personally identifiable information.</p>
                <p class="small">Proceeding directly to final output...</p>
            </div>
        `;

        // Show final output directly
        setTimeout(() => {
            populateFinalOutput(currentText, [], false);
            showSection('output-section');
        }, 1500);
        return;
    }

    // Sort entities by start position
    const sortedEntities = [...currentEntities].sort((a, b) => a.start - b.start);

    let highlightedText = currentText;
    let offset = 0;

    // Apply highlighting in reverse order to maintain positions
    for (let i = sortedEntities.length - 1; i >= 0; i--) {
        const entity = sortedEntities[i];
        const entityClass = getEntityClass(entity.label);
        const highlightedSpan = `<span class="entity ${entityClass}" data-entity-id="${i}" data-label="${entity.label}" onclick="editEntity(${i})">${entity.text}</span>`;

        highlightedText = highlightedText.substring(0, entity.start) +
                         highlightedSpan +
                         highlightedText.substring(entity.end);
    }

    highlightedTextDiv.innerHTML = highlightedText;
}

function getEntityClass(label) {
    const classMap = {
        'person': 'entity-person',
        'address': 'entity-address',
        'address state': 'entity-address-state',
        'address country': 'entity-address-country',
        'identification number': 'entity-identification-number',
        'dates': 'entity-dates',
        'languages': 'entity-languages',
        'groups': 'entity-groups',
        'company': 'entity-company'
    };
    return classMap[label.toLowerCase()] || 'entity-default';
}

function editEntity(entityIndex) {
    currentEditingEntity = entityIndex;
    const entity = currentEntities[entityIndex];

    // Populate modal
    document.getElementById('entity-text').value = entity.text;
    document.getElementById('entity-label').value = entity.label;

    // Show modal
    const modal = new bootstrap.Modal(document.getElementById('entityEditModal'));
    modal.show();
}

function saveEntityChanges() {
    if (currentEditingEntity === null) return;

    const newText = document.getElementById('entity-text').value.trim();
    const newLabel = document.getElementById('entity-label').value;

    if (!newText) {
        alert('Entity text cannot be empty.');
        return;
    }

    // Update entity
    const entity = currentEntities[currentEditingEntity];
    const oldText = entity.text;
    const oldLength = entity.text.length;
    const newLength = newText.length;
    const lengthDiff = newLength - oldLength;

    // Update the current text first
    currentText = currentText.substring(0, entity.start) +
                  newText +
                  currentText.substring(entity.end);

    // Update entity properties
    entity.text = newText;
    entity.label = newLabel;
    entity.end = entity.start + newLength;

    // Adjust positions of subsequent entities
    for (let i = 0; i < currentEntities.length; i++) {
        if (i !== currentEditingEntity && currentEntities[i].start >= entity.end - lengthDiff) {
            currentEntities[i].start += lengthDiff;
            currentEntities[i].end += lengthDiff;
        }
    }

    // Refresh display
    displayEntitiesForReview();

    // Hide modal
    bootstrap.Modal.getInstance(document.getElementById('entityEditModal')).hide();
    currentEditingEntity = null;
}

function deleteEntity() {
    if (currentEditingEntity === null) return;

    // Remove entity from array
    currentEntities.splice(currentEditingEntity, 1);

    // Refresh display
    displayEntitiesForReview();

    // Hide modal
    bootstrap.Modal.getInstance(document.getElementById('entityEditModal')).hide();
    currentEditingEntity = null;
}

function showAnonymizationOptions() {
    showSection('anonymization-section');
}

function handleAnonymizationChoice() {
    const anonymizeChoice = document.querySelector('input[name="anonymize"]:checked').value;
    const relationshipOptions = document.getElementById('relationship-options');

    if (anonymizeChoice === 'yes') {
        relationshipOptions.style.display = 'block';
    } else {
        relationshipOptions.style.display = 'none';
    }
}

async function applyAnonymization() {
    const anonymizeChoice = document.querySelector('input[name="anonymize"]:checked').value;

    if (anonymizeChoice === 'no') {
        // Just show the original text
        populateFinalOutput(currentText, currentEntities, false);
        showSection('output-section');
        return;
    }

    const relationshipScope = document.querySelector('input[name="relationships"]:checked').value;

    setButtonState('apply-anonymization-btn', true);

    try {
        // Update entities and text on server
        await fetch('/update_entities', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                entities: currentEntities,
                text: currentText
            })
        });

        // Apply anonymization
        const response = await fetch('/anonymize', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                maintain_relationships: true,
                relationship_scope: relationshipScope
            })
        });

        const data = await response.json();

        if (data.success) {
            populateFinalOutput(data.anonymized_text, currentEntities, true);
            showSection('output-section');
        } else {
            alert('Error: ' + data.error);
        }
    } catch (error) {
        console.error('Error applying anonymization:', error);
        alert('An error occurred while anonymizing the text. Please try again.');
    } finally {
        setButtonState('apply-anonymization-btn', false);
    }
}

function populateFinalOutput(finalText, entities, isAnonymized) {
    // Populate original text (collapsible)
    document.getElementById('original-text').textContent = originalText;

    // Box 1: Populate modified text with highlighted entities
    const modifiedTextDiv = document.getElementById('modified-text');
    if (entities.length === 0) {
        modifiedTextDiv.textContent = currentText;
    } else {
        // Create highlighted version of modified text
        const sortedEntities = [...entities].sort((a, b) => a.start - b.start);
        let highlightedModifiedText = currentText;

        // Apply highlighting in reverse order to maintain positions
        for (let i = sortedEntities.length - 1; i >= 0; i--) {
            const entity = sortedEntities[i];
            const entityClass = getEntityClass(entity.label);
            const highlightedSpan = `<span class="entity ${entityClass}" title="${entity.label}">${entity.text}</span>`;

            highlightedModifiedText = highlightedModifiedText.substring(0, entity.start) +
                                     highlightedSpan +
                                     highlightedModifiedText.substring(entity.end);
        }
        modifiedTextDiv.innerHTML = highlightedModifiedText;
    }

    // Box 2: Populate final anonymized text
    document.getElementById('final-text').textContent = finalText;

    // Update final text title based on anonymization status
    const titleElement = document.getElementById('final-text-title');
    if (titleElement) {
        titleElement.textContent = isAnonymized ? '🔒 Anonymized Text' : '📝 Text (No Anonymization Applied)';
    }

    // Populate entities summary
    const entitiesSummary = document.getElementById('entities-summary');
    if (entities.length === 0) {
        entitiesSummary.innerHTML = '<p class="text-success mb-0">✅ No PII entities detected</p>';
        document.getElementById('entities-summary-section').style.display = 'none';
    } else {
        const entityCounts = {};
        entities.forEach(entity => {
            entityCounts[entity.label] = (entityCounts[entity.label] || 0) + 1;
        });

        let summaryHtml = '<div class="row">';
        Object.entries(entityCounts).forEach(([label, count]) => {
            const entityClass = getEntityClass(label);
            summaryHtml += `
                <div class="col-md-6 mb-2">
                    <span class="entity ${entityClass}" style="font-size: 0.9em;">
                        ${label}: ${count}
                    </span>
                </div>
            `;
        });
        summaryHtml += '</div>';

        if (isAnonymized) {
            summaryHtml += '<div class="mt-2"><small class="text-muted">Final entities after your modifications and anonymization</small></div>';
        } else {
            summaryHtml += '<div class="mt-2"><small class="text-muted">Final entities after your modifications</small></div>';
        }
        entitiesSummary.innerHTML = summaryHtml;
        document.getElementById('entities-summary-section').style.display = 'block';
    }
}

function copyToClipboard(type = 'anonymized') {
    let textToCopy;
    let feedbackText;

    if (type === 'original') {
        textToCopy = originalText;
        feedbackText = '✅ Original text copied to clipboard!';
    } else if (type === 'modified') {
        textToCopy = currentText;
        feedbackText = '✅ Modified text copied to clipboard!';
    } else {
        textToCopy = document.getElementById('final-text').textContent;
        feedbackText = '✅ Anonymized text copied to clipboard!';
    }

    navigator.clipboard.writeText(textToCopy).then(() => {
        // Show feedback
        const feedback = document.getElementById('copy-feedback');
        feedback.textContent = feedbackText;
        feedback.style.display = 'block';
        feedback.classList.add('fade-feedback');

        setTimeout(() => {
            feedback.style.display = 'none';
            feedback.classList.remove('fade-feedback');
        }, 2000);
    }).catch(err => {
        console.error('Failed to copy text: ', err);
        alert('Failed to copy text to clipboard. Please copy manually.');
    });
}

function backToEdit() {
    showSection('');
    document.getElementById('input-text').focus();
}

function startOver() {
    // Reset all state
    currentEntities = [];
    currentText = '';
    originalText = '';
    currentEditingEntity = null;

    // Clear form
    document.getElementById('input-text').value = '';
    document.getElementById('chunk-info').style.display = 'none';

    // Reset radio buttons
    document.getElementById('anonymize-no').checked = true;
    document.getElementById('rel-within').checked = true;
    handleAnonymizationChoice();

    // Show only the input section
    showSection('');
    document.getElementById('input-text').focus();
}

function showSection(sectionId) {
    // Hide all sections
    const sections = ['entity-review-section', 'anonymization-section', 'output-section'];
    sections.forEach(id => {
        document.getElementById(id).style.display = 'none';
    });

    // Show requested section
    if (sectionId) {
        document.getElementById(sectionId).style.display = 'block';
    }
}

function showLoading(show) {
    const modal = document.getElementById('loadingModal');
    if (show) {
        new bootstrap.Modal(modal).show();
    } else {
        const modalInstance = bootstrap.Modal.getInstance(modal);
        if (modalInstance) {
            modalInstance.hide();
        }
    }
}

function setButtonState(buttonId, disabled) {
    const button = document.getElementById(buttonId);
    const spinner = button.querySelector('.spinner-border');

    button.disabled = disabled;
    if (spinner) {
        spinner.style.display = disabled ? 'inline-block' : 'none';
    }
}

async function loadSystemInfo() {
    try {
        const response = await fetch('/system_info');
        const data = await response.json();

        // Update GPU info
        const gpuIndicator = document.getElementById('gpu-indicator');
        const gpuText = document.getElementById('gpu-text');

        if (data.cuda_available) {
            gpuIndicator.textContent = '🚀';
            if (data.cuda_device_count > 1) {
                gpuText.textContent = `${data.cuda_device_count} GPUs available!`;
            } else {
                gpuText.textContent = 'GPU available!';
            }
            gpuText.style.color = '#28a745';
        } else {
            gpuIndicator.textContent = '💪';
            gpuText.textContent = 'CPU mode (still powerful!)';
            gpuText.style.color = '#6f42c1';
        }

        // Update RAM info
        const ramIndicator = document.getElementById('ram-indicator');
        const ramText = document.getElementById('ram-text');

        if (data.total_ram_gb >= 16) {
            ramIndicator.textContent = '💾';
            ramText.textContent = `${data.total_ram_gb}GB RAM ✓`;
            ramText.style.color = '#28a745';
        } else {
            ramIndicator.textContent = '⚠️';
            ramText.textContent = `${data.total_ram_gb}GB RAM (16GB+ recommended)`;
            ramText.style.color = '#ffc107';
        }

    } catch (error) {
        console.error('Error loading system info:', error);
        // Fallback display
        document.getElementById('gpu-indicator').textContent = '❓';
        document.getElementById('gpu-text').textContent = 'System info unavailable';
        document.getElementById('ram-indicator').textContent = '❓';
        document.getElementById('ram-text').textContent = 'Memory info unavailable';
    }
}

// Dictionary management functions
async function handleRelationshipChoice() {
    const selectedValue = document.querySelector('input[name="relationships"]:checked').value;
    const dictInfo = document.getElementById('dict-status-info');

    if (selectedValue === 'across') {
        // Check if dictionary exists
        try {
            const response = await fetch('/check_session_dict');
            const data = await response.json();

            if (data.exists) {
                updateDictStatusDisplay(data);
                dictInfo.style.display = 'block';

                // Show modal for user choice
                const modal = new bootstrap.Modal(document.getElementById('dictStatusModal'));
                document.getElementById('dict-entity-count').textContent = data.count;
                modal.show();
            } else {
                dictInfo.style.display = 'none';
            }
        } catch (error) {
            console.error('Error checking dictionary:', error);
        }
    } else {
        dictInfo.style.display = 'none';
    }
}

function updateDictStatusDisplay(data) {
    const content = document.getElementById('dict-status-content');
    const deleteBtn = document.getElementById('delete-dict-btn');

    if (data.exists) {
        const lastModified = new Date(data.last_modified).toLocaleString();
        content.innerHTML = `
            <small>
                <strong>Entities:</strong> ${data.count}<br>
                <strong>Last updated:</strong> ${lastModified}
            </small>
        `;
        deleteBtn.style.display = 'inline-block';
    } else {
        content.innerHTML = '<small class="text-muted">No existing dictionary found.</small>';
        deleteBtn.style.display = 'none';
    }
}

async function deleteDictionary() {
    const modal = new bootstrap.Modal(document.getElementById('dictStatusModal'));
    modal.show();
}

async function confirmDeleteDictionary() {
    try {
        const response = await fetch('/delete_session_dict', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            }
        });

        const data = await response.json();

        if (data.success) {
            // Hide dictionary status
            document.getElementById('dict-status-info').style.display = 'none';

            // Close modal
            const modal = bootstrap.Modal.getInstance(document.getElementById('dictStatusModal'));
            modal.hide();

            // Show feedback
            showTemporaryMessage('Dictionary deleted successfully!', 'success');
        } else {
            alert('Error deleting dictionary: ' + data.message);
        }
    } catch (error) {
        console.error('Error deleting dictionary:', error);
        alert('Error deleting dictionary. Please try again.');
    }
}

// Save note functionality
function showSaveNoteModal() {
    const modal = new bootstrap.Modal(document.getElementById('saveNoteModal'));
    document.getElementById('note-name').value = '';
    modal.show();
}

async function saveNote() {
    const noteName = document.getElementById('note-name').value.trim();

    if (!noteName) {
        alert('Please enter a note name.');
        return;
    }

    try {
        const saveData = {
            note_name: noteName,
            anonymized_text: document.getElementById('final-text').textContent,
            maintain_relationships: document.querySelector('input[name="anonymize"]:checked')?.value === 'yes',
            relationship_scope: document.querySelector('input[name="relationships"]:checked')?.value || 'within'
        };

        const response = await fetch('/save_note', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(saveData)
        });

        const data = await response.json();

        if (data.success) {
            // Close modal
            const modal = bootstrap.Modal.getInstance(document.getElementById('saveNoteModal'));
            modal.hide();

            // Show success feedback
            const feedback = document.getElementById('save-feedback');
            feedback.textContent = `💾 Note "${noteName}" saved successfully! (ID: ${data.note_id.substring(0, 8)}...)`;
            feedback.style.display = 'block';
            setTimeout(() => {
                feedback.style.display = 'none';
            }, 5000);
        } else {
            alert('Error saving note: ' + data.error);
        }
    } catch (error) {
        console.error('Error saving note:', error);
        alert('Error saving note. Please try again.');
    }
}

function showTemporaryMessage(message, type = 'success') {
    const alertDiv = document.createElement('div');
    alertDiv.className = `alert alert-${type} alert-dismissible fade show position-fixed`;
    alertDiv.style.cssText = 'top: 20px; right: 20px; z-index: 9999; max-width: 400px;';
    alertDiv.innerHTML = `
        ${message}
        <button type="button" class="btn-close" data-bs-dismiss="alert"></button>
    `;

    document.body.appendChild(alertDiv);

    setTimeout(() => {
        if (alertDiv.parentNode) {
            alertDiv.remove();
        }
    }, 5000);
}