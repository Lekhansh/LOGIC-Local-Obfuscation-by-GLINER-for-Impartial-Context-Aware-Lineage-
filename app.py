from flask import Flask, render_template, request, jsonify, session
import html
import re
import torch
from gliner import GLiNER
import uuid
import time
from fuzzywuzzy import fuzz
import psutil
import platform
import json
import os
from datetime import datetime

app = Flask(__name__)
app.secret_key = 'your-secret-key-change-this-in-production'

# Global model variable
model = None
labels = ["person", "address", "address state", "address country",
          "identification number", "dates", "languages", "groups", "company"]

# Color mapping for entity types
ENTITY_COLORS = {
    "person": {"bg": "#ffebee", "text": "#c62828", "border": "#e57373"},
    "address": {"bg": "#e8f5e8", "text": "#2e7d32", "border": "#81c784"},
    "address state": {"bg": "#e0f2f1", "text": "#00695c", "border": "#4db6ac"},
    "address country": {"bg": "#e1f5fe", "text": "#0277bd", "border": "#4fc3f7"},
    "identification number": {"bg": "#fff3e0", "text": "#ef6c00", "border": "#ffb74d"},
    "dates": {"bg": "#f3e5f5", "text": "#7b1fa2", "border": "#ba68c8"},
    "languages": {"bg": "#fce4ec", "text": "#c2185b", "border": "#f06292"},
    "groups": {"bg": "#e8eaf6", "text": "#3f51b5", "border": "#7986cb"},
    "company": {"bg": "#fff8e1", "text": "#f57f17", "border": "#ffcc02"}
}

def get_entity_colors():
    """Get the entity color mapping for frontend"""
    return ENTITY_COLORS

# Constants
ACROSS_SESSION_DICT_FILE = "across_session_dict.json"
SAVED_NOTES_DIR = "saved_notes"

def replace_non_breaking_spaces(text):
    """Replace Unicode non-breaking spaces with regular spaces"""
    text = text.replace('\xa0', ' ')
    text = html.unescape(text)
    text = text.replace('\xa0', ' ')
    return text

def replace_escaped_newlines(text):
    """Replace escaped newlines"""
    new_text, n1 = re.subn(r'^\\n', '\n', text)
    new_text, n2 = re.subn(r'\\n$', '\n', new_text)
    return new_text, n1, n2

class TokenSplitterBase:
    def __init__(self):
        pass

    def __call__(self, text):
        pass

class WhitespaceTokenSplitter(TokenSplitterBase):
    def __init__(self):
        self.whitespace_pattern = re.compile(r'\w+(?:[-_]\w+)*|\S')

    def __call__(self, text):
        for match in self.whitespace_pattern.finditer(text):
            yield match.group(), match.start(), match.end()

def initialize_model():
    """Initialize the GLiNER model"""
    global model
    if model is None:
        print("Loading GLINER model...")
        model = GLiNER.from_pretrained("Lekhansh/modern-gliner-large-mednotes-deidentifier", device="cpu")
        model.data_processor.transformer_tokenizer.add_prefix_space = True
        torch.set_float32_matmul_precision('high')
        model.to(torch.device('cpu'))
        model.eval()
        print("Model loaded successfully")
    return model

def chunk_text(text, max_tokens=2000, overlap_tokens=25):
    """Split text into chunks with overlap"""
    splitter = WhitespaceTokenSplitter()
    tokens = list(splitter(text))

    if len(tokens) <= max_tokens:
        return [text], 1

    chunks = []
    start_idx = 0

    while start_idx < len(tokens):
        # Determine end index for this chunk
        end_idx = min(start_idx + max_tokens, len(tokens))

        # Extract chunk text
        chunk_start_pos = tokens[start_idx][1]  # start position of first token
        chunk_end_pos = tokens[end_idx - 1][2]  # end position of last token
        chunk_text = text[chunk_start_pos:chunk_end_pos]
        chunks.append(chunk_text)

        # Move start index for next chunk (with overlap)
        if end_idx >= len(tokens):
            break
        start_idx = max(start_idx + 1, end_idx - overlap_tokens)

    return chunks, len(chunks)

@app.route('/')
def index():
    """Main page"""
    return render_template('index.html')

@app.route('/process_text', methods=['POST'])
def process_text():
    """Process the input text through all steps"""
    try:
        data = request.get_json()
        text = data.get('text', '').strip()

        if not text:
            return jsonify({'error': 'No text provided'}), 400

        # Step 1: Preprocess text
        processed_text = replace_non_breaking_spaces(text)
        processed_text, n1, n2 = replace_escaped_newlines(processed_text)

        # Step 2: Check length and chunk if necessary
        chunks, num_chunks = chunk_text(processed_text)

        # Initialize model if not already done
        model = initialize_model()

        # Step 3: Get predictions for all chunks
        all_entities = []
        chunk_results = []

        for i, chunk in enumerate(chunks):
            predictions = model.predict_entities(chunk, labels=labels, threshold=0.2)

            # Adjust entity positions for chunk offset
            chunk_start = processed_text.find(chunk)
            adjusted_predictions = []
            for pred in predictions:
                adjusted_pred = pred.copy()
                adjusted_pred['start'] += chunk_start
                adjusted_pred['end'] += chunk_start
                adjusted_predictions.append(adjusted_pred)

            all_entities.extend(adjusted_predictions)
            chunk_results.append({
                'chunk_index': i,
                'text': chunk,
                'entities': predictions
            })

        # Remove duplicate entities (overlapping chunks might produce duplicates)
        unique_entities = []
        for entity in all_entities:
            is_duplicate = False
            for existing in unique_entities:
                if (abs(entity['start'] - existing['start']) < 5 and
                    abs(entity['end'] - existing['end']) < 5 and
                    entity['label'] == existing['label']):
                    is_duplicate = True
                    break
            if not is_duplicate:
                unique_entities.append(entity)

        # Store in session for later use
        session['original_text'] = text
        session['processed_text'] = processed_text
        session['entities'] = unique_entities
        session['model_predictions'] = unique_entities.copy()  # Store original model predictions
        session['num_chunks'] = num_chunks

        return jsonify({
            'success': True,
            'processed_text': processed_text,
            'entities': unique_entities,
            'num_chunks': num_chunks,
            'chunks_info': f"Text was split into {num_chunks} chunk{'s' if num_chunks > 1 else ''}" if num_chunks > 1 else "Text processed as single chunk"
        })

    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/update_entities', methods=['POST'])
def update_entities():
    """Update entities after user modifications"""
    try:
        data = request.get_json()
        updated_entities = data.get('entities', [])
        updated_text = data.get('text', '')

        # Store updated entities and text in session
        session['entities'] = updated_entities
        if updated_text:
            session['processed_text'] = updated_text

        return jsonify({'success': True})

    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/anonymize', methods=['POST'])
def anonymize():
    """Anonymize the text based on user choices"""
    try:
        data = request.get_json()
        maintain_relationships = data.get('maintain_relationships', False)
        relationship_scope = data.get('relationship_scope', 'within')  # 'within' or 'across'

        entities = session.get('entities', [])
        processed_text = session.get('processed_text', '')

        # Initialize or get replacement dictionary
        if maintain_relationships and relationship_scope == 'across':
            # Use persistent across-session dictionary
            replacements = load_across_session_dict()
            dict_key = "across_session"
        else:
            # Use session-based dictionary
            dict_key = f"replacements_{relationship_scope}" if maintain_relationships else "replacements_none"
            if dict_key not in session:
                session[dict_key] = {}
            replacements = session[dict_key].copy()

        # Sort entities by start position (descending) to avoid position shifts
        sorted_entities = sorted(entities, key=lambda x: x['start'], reverse=True)

        anonymized_text = processed_text

        for entity in sorted_entities:
            original_text = entity['text']
            label = entity['label']
            start = entity['start']
            end = entity['end']

            # Check for fuzzy match first (within same entity type)
            existing_replacement = find_fuzzy_match(original_text, label, replacements, threshold=0.95)

            if existing_replacement:
                replacement = existing_replacement
            else:
                # Ensure entity type exists in replacements dict
                if label not in replacements:
                    replacements[label] = []

                # Generate new replacement
                replacement = generate_replacement(label, len(replacements[label]))
                # Store replacement mapping for future matching
                normalized_key = original_text.lower().strip()
                replacements[label].append({
                    'original': normalized_key,
                    'replacement': replacement
                })

            # Replace in text
            anonymized_text = anonymized_text[:start] + replacement + anonymized_text[end:]

        # Save updated replacements
        if dict_key == "across_session":
            save_across_session_dict(replacements)
        else:
            session[dict_key] = replacements

        return jsonify({
            'success': True,
            'anonymized_text': anonymized_text,
            'replacements_used': len(replacements)
        })

    except Exception as e:
        return jsonify({'error': str(e)}), 500

def find_fuzzy_match(entity_text, entity_label, replacements, threshold=0.85):
    """Find fuzzy match for entity text in existing replacements within the same entity type"""
    normalized_text = entity_text.lower().strip()

    # Get replacements list for this specific entity type only
    entity_replacements = replacements.get(entity_label, [])

    if not entity_replacements:
        return None

    # First try exact match
    for entry in entity_replacements:
        if entry['original'] == normalized_text:
            return entry['replacement']

    # For multiword entities, split and check each word
    words = normalized_text.split()
    if len(words) > 1:
        for word in words:
            word = word.strip()
            if len(word) < 2:  # Skip very short words
                continue

            # Check fuzzy match for each word against existing entries of same entity type
            for entry in entity_replacements:
                existing_words = entry['original'].split()
                for existing_word in existing_words:
                    if len(existing_word) < 2:
                        continue

                    # Calculate fuzzy ratio using partial_ratio for better substring matching
                    ratio = fuzz.partial_ratio(word, existing_word) / 100.0
                    if ratio >= threshold:
                        return entry['replacement']

    # Check fuzzy match for the entire phrase using partial_ratio
    for entry in entity_replacements:
        ratio = fuzz.partial_ratio(normalized_text, entry['original']) / 100.0
        if ratio >= threshold:
            return entry['replacement']

    return None

def generate_replacement(label, count):
    """Generate appropriate replacement text for entity type"""
    replacements_map = {
        'person': f'[PERSON_{count+1}]',
        'address': f'[ADDRESS_{count+1}]',
        'address state': f'[STATE_{count+1}]',
        'address country': f'[COUNTRY_{count+1}]',
        'identification number': f'[ID_{count+1}]',
        'dates': f'[DATE_{count+1}]',
        'languages': f'[LANGUAGE_{count+1}]',
        'groups': f'[GROUP_{count+1}]',
        'company': f'[COMPANY_{count+1}]'
    }

    return replacements_map.get(label.lower(), f'[{label.upper()}_{count+1}]')

def load_across_session_dict():
    """Load the across-session dictionary from file or initialize clean structure"""
    if os.path.exists(ACROSS_SESSION_DICT_FILE):
        try:
            with open(ACROSS_SESSION_DICT_FILE, 'r', encoding='utf-8') as f:
                data = json.load(f)
                # Validate structure - should be entity-type keys with list values
                if isinstance(data, dict) and all(isinstance(v, list) for v in data.values()):
                    return data
                else:
                    # Invalid or legacy format - start fresh
                    return {}
        except (json.JSONDecodeError, IOError):
            return {}
    return {}

def save_across_session_dict(replacements_dict):
    """Save the across-session dictionary to file"""
    try:
        with open(ACROSS_SESSION_DICT_FILE, 'w', encoding='utf-8') as f:
            json.dump(replacements_dict, f, ensure_ascii=False, indent=2)
        return True
    except IOError:
        return False

def check_across_session_dict_exists():
    """Check if across-session dictionary file exists and return info"""
    if os.path.exists(ACROSS_SESSION_DICT_FILE):
        try:
            with open(ACROSS_SESSION_DICT_FILE, 'r', encoding='utf-8') as f:
                data = json.load(f)
                # Count total entries across all entity types
                total_count = 0
                if isinstance(data, dict):
                    for entity_type, entries in data.items():
                        if isinstance(entries, list):
                            total_count += len(entries)
                return {
                    'exists': True,
                    'count': total_count,
                    'last_modified': datetime.fromtimestamp(os.path.getmtime(ACROSS_SESSION_DICT_FILE)).isoformat()
                }
        except (json.JSONDecodeError, IOError):
            return {'exists': False}
    return {'exists': False}

def ensure_saved_notes_dir():
    """Ensure the saved notes directory exists"""
    if not os.path.exists(SAVED_NOTES_DIR):
        os.makedirs(SAVED_NOTES_DIR)

@app.route('/system_info', methods=['GET'])
def system_info():
    """Get system information including CUDA availability and RAM"""
    try:
        # Check CUDA availability
        cuda_available = torch.cuda.is_available()
        cuda_device_count = torch.cuda.device_count() if cuda_available else 0

        # Get RAM information
        memory = psutil.virtual_memory()
        total_ram_gb = round(memory.total / (1024**3), 1)
        available_ram_gb = round(memory.available / (1024**3), 1)

        # Get system info
        system_info = {
            'cuda_available': cuda_available,
            'cuda_device_count': cuda_device_count,
            'total_ram_gb': total_ram_gb,
            'available_ram_gb': available_ram_gb,
            'platform': platform.system(),
            'processor': platform.processor() if platform.processor() else platform.machine()
        }

        return jsonify(system_info)
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/check_session_dict', methods=['GET'])
def check_session_dict():
    """Check if across-session dictionary exists"""
    try:
        dict_info = check_across_session_dict_exists()
        return jsonify(dict_info)
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/delete_session_dict', methods=['POST'])
def delete_session_dict():
    """Delete the across-session dictionary file"""
    try:
        if os.path.exists(ACROSS_SESSION_DICT_FILE):
            os.remove(ACROSS_SESSION_DICT_FILE)
            return jsonify({'success': True, 'message': 'Dictionary deleted successfully'})
        else:
            return jsonify({'success': False, 'message': 'Dictionary file not found'})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/entity_colors', methods=['GET'])
def entity_colors():
    """Get entity color mapping for frontend"""
    try:
        return jsonify(ENTITY_COLORS)
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/save_note', methods=['POST'])
def save_note():
    """Save the complete note with all details"""
    try:
        data = request.get_json()
        note_name = data.get('note_name', '').strip()

        if not note_name:
            return jsonify({'error': 'Note name is required'}), 400

        # Generate unique ID
        note_id = str(uuid.uuid4())
        timestamp = datetime.now().isoformat()

        # Gather all session data
        original_text = session.get('original_text', '')
        processed_text = session.get('processed_text', '')
        entities = session.get('entities', [])

        # Get model predictions (original entities before user modifications)
        model_predictions = session.get('model_predictions', entities)

        # Check if user made any modifications
        user_modified = len(entities) != len(model_predictions) or any(
            e1 != e2 for e1, e2 in zip(entities, model_predictions)
        )

        # Get anonymized text if available
        anonymized_text = data.get('anonymized_text', '')
        anonymization_settings = {
            'maintain_relationships': data.get('maintain_relationships', False),
            'relationship_scope': data.get('relationship_scope', 'within')
        }

        # Prepare comprehensive note data
        note_data = {
            'note_id': note_id,
            'note_name': note_name,
            'timestamp': timestamp,
            'original_text': original_text,
            'processed_text': processed_text,
            'model_predictions': model_predictions,
            'user_annotations': entities,
            'user_modified': user_modified,
            'anonymized_text': anonymized_text,
            'anonymization_settings': anonymization_settings,
            'metadata': {
                'num_chunks': session.get('num_chunks', 1),
                'total_entities_detected': len(model_predictions),
                'total_entities_final': len(entities),
                'entity_types': list(set(e['label'] for e in entities)),
                'processing_notes': f"Text was processed in {session.get('num_chunks', 1)} chunk(s)"
            }
        }

        # Ensure directory exists
        ensure_saved_notes_dir()

        # Save to file
        filename = f"{note_id}_{note_name.replace(' ', '_')}.json"
        filepath = os.path.join(SAVED_NOTES_DIR, filename)

        with open(filepath, 'w', encoding='utf-8') as f:
            json.dump(note_data, f, ensure_ascii=False, indent=2)

        return jsonify({
            'success': True,
            'note_id': note_id,
            'filename': filename,
            'message': f'Note "{note_name}" saved successfully'
        })

    except Exception as e:
        return jsonify({'error': str(e)}), 500

if __name__ == '__main__':
    app.run(debug=True, host='0.0.0.0', port=5000)